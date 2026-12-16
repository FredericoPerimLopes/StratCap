import fs from 'fs';
import os from 'os';
import path from 'path';
import fc from 'fast-check';
import { ApprovalRequest, FundBankProfile, InvestorBankAccount, PaymentBatch, PaymentInstruction, User, sequelize } from '../src/models';
import { LIFECYCLES } from '../src/models/lifecycles';
import { secretsManager } from '../src/config/secrets';
import { encryptJson } from '../src/services/banking/bankDetails';
import type { AdHocItem } from '../src/services/banking/payables';
import { cancelBatch, createBatch, markBatchSent, submitBatch } from '../src/services/banking/paymentBatchService';
import { markInstructionReturned, markInstructionSettled } from '../src/services/banking/paymentSettlement';
import { approvalService } from '../src/services/governance';
import '../src/services/banking';
import { LocalStorageDriver, resetStorageForTests } from '../src/services/storage';
import { IllegalTransitionError, Machine } from '../src/utils/stateMachine';
import { createTestFund, createTestFundFamily, createTestInvestor, createTestUser } from './helpers/testData';

// Needs Postgres. Generated sequences of payment actions run against the real services; after
// every action the whole payment state is read back and three invariants are checked:
// - the money for one payable leaves at most once: at most one of its instructions is released,
//   sent or settled (a returned one came back, so the payable may be paid again), and at most one
//   is waiting to be paid or paid (the claim that stops a second batch from taking it);
// - nobody approves a release of a batch they built or submitted;
// - every record is in a status of its table, reached by changes its table allows.

type Actor = { id: number; role: string };
interface Payable { reference: string; investor: number; cents: number }
interface Model { payables: Payable[] }
interface Real { seen: Map<string, string> }

let users: Actor[] = [];
let investors: number[] = [];
let fundId = 0;
let storageRoot = '';

/** The services refuse a wrong action with a 4xx; anything else, and any refusal by the table, is a finding. */
const refusedAsExpected = (error: unknown): boolean =>
  !(error instanceof IllegalTransitionError)
  && typeof (error as { statusCode?: unknown })?.statusCode === 'number'
  && (error as { statusCode: number }).statusCode >= 400
  && (error as { statusCode: number }).statusCode < 500;

const attempt = async (action: () => Promise<unknown>): Promise<void> => {
  try {
    await action();
  } catch (error) {
    if (!refusedAsExpected(error)) throw error;
  }
};

const batchRequest = (items: AdHocItem[]) => ({ sourceType: 'ad_hoc', fundId, currency: 'USD', format: 'nacha', items });

/** Counts back from the newest row, so most actions land on the records still in play. */
const nth = <T>(rows: T[], index: number): T | undefined => (rows.length ? rows[rows.length - 1 - (index % rows.length)] : undefined);
/**
 * Which record an action is taken on: usually one in a status the action applies to, sometimes
 * any record, so that wrong actions are tried as well. Counted from the newest.
 */
interface Target { index: number; anyRecord: boolean }
const pick = <T extends { status: string }>(rows: T[], target: Target, applies: string[]): T | undefined =>
  nth(target.anyRecord ? rows : rows.filter((r) => applies.includes(r.status)), target.index);
const describeTarget = (target: Target) => `${target.anyRecord ? 'any' : 'eligible'} #${target.index}`;

const batches = () => PaymentBatch.findAll({ order: [['id', 'ASC']] });
const instructions = () => PaymentInstruction.findAll({ order: [['id', 'ASC']] });

/** Every status a record can reach from `from` through its table. */
const reachable = (machine: Machine, from: string): Set<string> => {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    for (const next of machine.transitions[queue.shift()!] ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
};

async function checkInvariants(real: Real): Promise<void> {
  const [allBatches, allInstructions, approvals] = await Promise.all([batches(), instructions(), ApprovalRequest.findAll()]);

  const list = (key: string) => allInstructions.filter((i) => i.sourceKey === key).map((i) => `#${i.id} ${i.status}`).join(', ');
  const count = (statuses: string[]) => {
    const counts = new Map<string, number>();
    for (const i of allInstructions) if (statuses.includes(i.status)) counts.set(i.sourceKey, (counts.get(i.sourceKey) ?? 0) + 1);
    return [...counts].filter(([, n]) => n > 1);
  };
  for (const [key, n] of count(['included', 'sent', 'settled'])) throw new Error(`Payable ${key} is paid ${n} times: ${list(key)}`);
  for (const [key] of count(['pending', 'included', 'sent', 'settled'])) throw new Error(`Payable ${key} is in two live batches: ${list(key)}`);

  for (const b of allBatches) {
    const approverIds: number[] = (b.metadata as { approval?: { approverIds?: number[] } } | null)?.approval?.approverIds ?? [];
    if (b.releasedAt && !approverIds.length) throw new Error(`Batch ${b.id} was released without an approver`);
    for (const maker of [b.createdBy, b.submittedBy]) {
      if (maker != null && approverIds.includes(maker)) throw new Error(`Batch ${b.id} was released by user ${maker}, who built or submitted it`);
    }
  }
  for (const a of approvals) {
    if (a.decisions.some((d) => d.decision === 'approved' && d.userId === a.makerId)) {
      throw new Error(`Approval request ${a.id} was approved by its maker, user ${a.makerId}`);
    }
  }

  const records: Array<[string, { id: number; status: string }[]]> = [
    ['PaymentBatch', allBatches],
    ['PaymentInstruction', allInstructions],
    ['ApprovalRequest', approvals],
  ];
  for (const [name, rows] of records) {
    const machine = (LIFECYCLES as Record<string, Machine>)[name];
    for (const row of rows) {
      if (!machine.states.includes(row.status)) throw new Error(`${name} ${row.id} is ${row.status}, which is not in its table`);
      const key = `${name}:${row.id}`;
      const before = real.seen.get(key);
      if (before !== undefined && before !== row.status && !reachable(machine, before).has(row.status)) {
        throw new Error(`${name} ${row.id} went from ${before} to ${row.status}, which its table does not allow`);
      }
      real.seen.set(key, row.status);
    }
  }
}

abstract class Step implements fc.AsyncCommand<Model, Real> {
  check(): boolean {
    return true;
  }
  async run(model: Model, real: Real): Promise<void> {
    await this.act(model);
    await checkInvariants(real);
  }
  abstract act(model: Model): Promise<void>;
  abstract toString(): string;
}

/** A new amount owed to an investor; nothing is written until it is put in a batch. */
class Owe extends Step {
  constructor(readonly investor: number, readonly cents: number) { super(); }
  async act(model: Model) {
    model.payables.push({ reference: `PAY-${model.payables.length + 1}`, investor: this.investor, cents: this.cents });
  }
  toString() { return `owe(investor ${this.investor}, ${this.cents} cents)`; }
}

/** A user builds a batch of some of the payables. */
class Build extends Step {
  constructor(readonly user: number, readonly picks: number[]) { super(); }
  async act(model: Model) {
    const chosen = [...new Set(this.picks.map((p) => nth(model.payables, p)).filter((p): p is Payable => Boolean(p)))];
    if (!chosen.length) return;
    await attempt(() => createBatch(users[this.user], batchRequest(chosen.map((p) => ({ investorEntityId: investors[p.investor], amount: (p.cents / 100).toFixed(2), reference: p.reference })))));
  }
  toString() { return `build(user ${this.user}, payables ${JSON.stringify(this.picks)})`; }
}

/** A user builds a batch that pays again every payable whose last payment came back. */
class PayAgain extends Step {
  constructor(readonly user: number) { super(); }
  async act() {
    const rows = await instructions();
    const returned = rows.filter((i) => i.status === 'returned' && !rows.some((r) => r.sourceKey === i.sourceKey && r.claimActive));
    const items = [...new Map(returned.map((i) => [i.sourceKey, {
      investorEntityId: i.investorEntityId,
      amount: i.amount,
      reference: (i.sourceRefs as { reference: string }).reference,
    }])).values()];
    if (!items.length) return;
    await attempt(() => createBatch(users[this.user], {
      ...batchRequest(items),
      includePreviouslyReturned: true,
      overrideReason: 'The investor confirmed the account again',
    }));
  }
  toString() { return `payAgain(user ${this.user})`; }
}

class Submit extends Step {
  constructor(readonly user: number, readonly batch: Target) { super(); }
  async act() {
    const batch = pick(await batches(), this.batch, ['draft']);
    if (batch) await attempt(() => submitBatch(users[this.user], batch.id));
  }
  toString() { return `submit(user ${this.user}, batch ${describeTarget(this.batch)})`; }
}

class Decide extends Step {
  constructor(readonly user: number, readonly batch: Target, readonly approve: boolean) { super(); }
  async act() {
    const batch = pick(await batches(), this.batch, ['pending_approval']);
    if (!batch?.approvalRequestId) return;
    const id = batch.approvalRequestId;
    await attempt(() => (this.approve ? approvalService.approve(id, users[this.user]) : approvalService.reject(id, users[this.user], 'Not now')));
  }
  toString() { return `${this.approve ? 'approve' : 'reject'}(user ${this.user}, batch ${describeTarget(this.batch)})`; }
}

/** Approves the release of the newest batch awaiting approval. */
class Approve extends Decide {
  constructor(user: number) { super(user, { index: 0, anyRecord: false }, true); }
}

class Send extends Step {
  constructor(readonly user: number, readonly batch: Target) { super(); }
  async act() {
    const batch = pick(await batches(), this.batch, ['released']);
    if (batch) await attempt(() => markBatchSent(users[this.user], batch.id));
  }
  toString() { return `send(user ${this.user}, batch ${describeTarget(this.batch)})`; }
}

class Cancel extends Step {
  constructor(readonly user: number, readonly batch: Target) { super(); }
  async act() {
    const batch = pick(await batches(), this.batch, ['draft', 'pending_approval', 'released']);
    if (batch) await attempt(() => cancelBatch(users[this.user], batch.id, 'Built by mistake'));
  }
  toString() { return `cancel(user ${this.user}, batch ${describeTarget(this.batch)})`; }
}

class Settle extends Step {
  constructor(readonly instruction: Target) { super(); }
  async act() {
    const instruction = pick(await instructions(), this.instruction, ['included', 'sent']);
    if (instruction) await attempt(() => markInstructionSettled(instruction.id, { settledAt: new Date(), bankReference: 'FED1' }));
  }
  toString() { return `settle(instruction ${describeTarget(this.instruction)})`; }
}

class Return extends Step {
  constructor(readonly user: number, readonly instruction: Target) { super(); }
  async act() {
    const instruction = pick(await instructions(), this.instruction, ['included', 'sent', 'settled']);
    if (instruction) await attempt(() => markInstructionReturned(instruction.id, { returnedAt: new Date(), reasonCode: 'R03', reason: 'No account', userId: users[this.user].id }));
  }
  toString() { return `return(user ${this.user}, instruction ${describeTarget(this.instruction)})`; }
}

const user = fc.nat({ max: 3 });
const index = fc.nat({ max: 3 });
const target = fc.record({ index: fc.nat({ max: 1 }), anyRecord: fc.nat({ max: 3 }).map((n) => n === 0) });
// Weighted so that sequences reach release, settlement and return, not only cancellation.
const steps = fc.commands([
  fc.oneof(
    { weight: 2, arbitrary: fc.tuple(fc.nat({ max: 1 }), fc.integer({ min: 1, max: 500_000 })).map(([investor, cents]) => new Owe(investor, cents)) },
    { weight: 2, arbitrary: fc.tuple(user, fc.array(index, { minLength: 1, maxLength: 3 })).map(([u, picks]) => new Build(u, picks)) },
    { weight: 2, arbitrary: user.map((u) => new PayAgain(u)) },
    { weight: 3, arbitrary: fc.tuple(user, target).map(([u, b]) => new Submit(u, b)) },
    { weight: 6, arbitrary: fc.tuple(user, target, fc.integer({ min: 0, max: 4 })).map(([u, b, no]) => new Decide(u, b, no > 0)) },
    { weight: 3, arbitrary: fc.tuple(user, target).map(([u, b]) => new Send(u, b)) },
    { weight: 1, arbitrary: fc.tuple(user, target).map(([u, b]) => new Cancel(u, b)) },
    { weight: 3, arbitrary: target.map((i) => new Settle(i)) },
    { weight: 3, arbitrary: fc.tuple(user, target).map(([u, i]) => new Return(u, i)) },
  ),
], { maxCommands: 50, size: 'max' });

// Users 0 and 1 are managers, 2 and 3 admins: all four may build, submit and approve, so only the
// services keep a maker from approving their own batch.
beforeAll(async () => {
  process.env.FIELD_ENCRYPTION_KEY = process.env.FIELD_ENCRYPTION_KEY || 'ab'.repeat(32);
  process.env.WIRE_CHANGE_COOLING_OFF_HOURS = '0';
  await secretsManager.initialize();
  storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'payment-lifecycle-'));
  resetStorageForTests(new LocalStorageDriver({ root: storageRoot }));

  users = [];
  for (const role of ['manager', 'manager', 'admin', 'admin']) {
    const created = await createTestUser({ role: role as User['role'], isActive: true });
    users.push({ id: created.id, role });
  }
  const family = await createTestFundFamily();
  fundId = (await createTestFund(family.id)).id;
  await FundBankProfile.create({
    fundId,
    companyName: 'STRATCAP FUND I',
    originatorName: 'StratCap Fund I LP',
    odfiBankName: 'First Test Bank',
    secretsEncrypted: encryptJson({ odfiRoutingNumber: '121000358', immediateOrigin: '123456789', companyIdentification: '1234567890' }),
  } as any);
  investors = [];
  for (const [n, accountNumber] of [[1, '11112222'], [2, '33334444']] as const) {
    const investor = await createTestInvestor({ name: `LP ${n}`, legalName: `LP ${n} LLC` });
    investors.push(investor.id);
    await InvestorBankAccount.create({
      investorEntityId: investor.id,
      currency: 'USD',
      accountHolderName: `LP ${n} LLC`,
      bankName: 'Second Test Bank',
      bankCountry: 'US',
      paymentRail: 'ach',
      accountType: 'checking',
      accountLast4: accountNumber.slice(-4),
      detailsEncrypted: encryptJson({ accountNumber, routingNumber: '021000021', iban: null }),
      status: 'active',
      activatedAt: new Date('2026-01-01T00:00:00Z'),
    } as any);
  }
});

afterAll(() => {
  resetStorageForTests();
  delete process.env.WIRE_CHANGE_COOLING_OFF_HOURS;
  if (storageRoot) fs.rmSync(storageRoot, { recursive: true, force: true });
});

const runSequence = async (sequence: Iterable<fc.AsyncCommand<Model, Real>>) => {
  await sequelize.query('TRUNCATE TABLE "PaymentInstructions", "PaymentBatches", "ApprovalRequests" RESTART IDENTITY CASCADE');
  await fc.asyncModelRun(() => ({ model: { payables: [] }, real: { seen: new Map() } }), sequence);
};

describe('payment lifecycle, as generated sequences of actions', () => {
  const newest: Target = { index: 0, anyRecord: false };
  const statuses = async () => ({
    batches: (await batches()).map((b) => b.status),
    instructions: (await instructions()).map((i) => i.status),
  });

  // Fixed sequences for the paths a random run reaches least often. The invariants are checked
  // after every step, as in the generated runs.
  it('pays a payable, takes the return, and pays it again exactly once', async () => {
    await runSequence([
      new Owe(0, 10_000), new Build(0, [0]), new Submit(0, newest), new Approve(2), new Send(1, newest), new Settle(newest),
      new Return(1, newest), new Build(2, [0]), new PayAgain(1), new Submit(1, newest), new Approve(3), new Send(3, newest), new Settle(newest),
      new PayAgain(0), new Build(2, [0]),
    ]);
    expect(await statuses()).toEqual({ batches: ['closed_with_returns', 'settled'], instructions: ['returned', 'settled'] });
  });

  it('does not let the person who built a batch release it, even when someone else submitted it', async () => {
    await runSequence([new Owe(1, 25_000), new Build(0, [0]), new Submit(1, newest), new Approve(0), new Submit(2, { index: 0, anyRecord: true })]);
    expect(await statuses()).toEqual({ batches: ['pending_approval'], instructions: ['pending'] });
    expect((await ApprovalRequest.findAll({ order: [['id', 'ASC']] })).map((a) => a.status)).toEqual(['failed', 'pending']);
  });

  it('does not pay a settled payable again', async () => {
    await runSequence([new Owe(0, 500), new Build(1, [0]), new Submit(1, newest), new Approve(3), new Settle(newest), new Build(0, [0]), new PayAgain(2)]);
    expect(await statuses()).toEqual({ batches: ['settled'], instructions: ['settled'] });
  });

  it('pays each payable at most once, keeps maker and checker apart and follows the tables', async () => {
    await fc.assert(fc.asyncProperty(steps, runSequence), { numRuns: 300, interruptAfterTimeLimit: 40_000 });
  }, 120_000);
});


