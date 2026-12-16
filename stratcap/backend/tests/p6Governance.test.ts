import { ApprovalService, policyRequiresApproval } from '../src/services/governance/approvalService';
import type { ApprovalStore, PolicyRecord, RequestRecord, NewRequestRecord } from '../src/services/governance/types';
import { ApprovalError } from '../src/services/governance/types';
import { canonicalJson, hashPayload, maskSensitive } from '../src/services/governance/canonical';
import { ChainVerifier, computeAuditHash, GENESIS_HASH, VerifiableRow } from '../src/services/governance/auditChain';
import { sanitizeAuditPayload } from '../src/middleware/auditMiddleware';
import { buildAuditWhere, toCsvLine } from '../src/services/governance/auditQuery';
import { holdForApproval } from '../src/services/governance/gate';
import { approvalService as liveService } from '../src/services/governance';

/**
 * In-memory ApprovalStore with real transaction semantics: writes become visible on commit,
 * a throwing transaction/savepoint discards its writes, and lockRequest blocks concurrent
 * transactions on the same id until the holder finishes (like SELECT ... FOR UPDATE).
 */
interface MemTx { writes: Map<number, RequestRecord>; audits: unknown[]; effects: string[]; releases: Array<() => void> }

class MemoryStore implements ApprovalStore {
  requests = new Map<number, RequestRecord>();
  policies = new Map<string, PolicyRecord>();
  audits: any[] = [];
  effects: string[] = [];
  private locks = new Map<number, Promise<void>>();
  private nextId = 1;

  async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const tx: MemTx = { writes: new Map(), audits: [], effects: [], releases: [] };
    try {
      const result = await fn(tx);
      tx.writes.forEach((record, id) => this.requests.set(id, structuredClone(record)));
      this.audits.push(...tx.audits);
      this.effects.push(...tx.effects);
      return result;
    } finally {
      tx.releases.forEach((release) => release());
    }
  }

  async savepoint<T>(tx: unknown, fn: (sp: unknown) => Promise<T>): Promise<T> {
    const parent = tx as MemTx;
    const sp: MemTx = { writes: new Map(), audits: [], effects: [], releases: [] };
    const result = await fn(sp);
    parent.effects.push(...sp.effects);
    return result;
  }

  async getPolicy(key: string) {
    return this.policies.get(key) ?? null;
  }

  async findOpenRequest(actionType: string, entityType: string, entityId: string) {
    const found = [...this.requests.values()].find(
      (r) => r.status === 'pending' && r.actionType === actionType && r.entityType === entityType && r.entityId === entityId,
    );
    return found ? structuredClone(found) : null;
  }

  async createRequest(data: NewRequestRecord, tx: unknown) {
    const record = { ...structuredClone(data), id: this.nextId++, createdAt: new Date() } as RequestRecord;
    (tx as MemTx).writes.set(record.id, record);
    return structuredClone(record);
  }

  async lockRequest(id: number, tx: unknown) {
    const previous = this.locks.get(id) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => { release = resolve; });
    this.locks.set(id, previous.then(() => mine));
    await previous;
    (tx as MemTx).releases.push(release);
    const record = this.requests.get(id);
    return record ? structuredClone(record) : null;
  }

  async saveRequest(record: RequestRecord, tx: unknown) {
    (tx as MemTx).writes.set(record.id, structuredClone(record));
  }

  async audit(entry: unknown, tx: unknown) {
    (tx as MemTx).audits.push(entry);
  }
}

const policy = (overrides: Partial<PolicyRecord> = {}): PolicyRecord => ({
  actionType: 'test_action',
  enabled: true,
  mandatory: false,
  thresholdAmount: null,
  approverRoles: ['admin', 'manager'],
  requiredApprovals: 1,
  expiryHours: 24,
  ...overrides,
});

const maker = { id: 1, role: 'manager' };
const checkerA = { id: 2, role: 'admin' };
const checkerB = { id: 3, role: 'manager' };

const submitInput = (overrides: Record<string, unknown> = {}) => ({
  actionType: 'test_action',
  entityType: 'thing',
  entityId: 42,
  amount: '5000.00',
  summary: 'Pay 5000',
  payload: { thingId: 42, amount: '5000.00', iban: 'GB33BUKB20201555555555' },
  maker,
  ...overrides,
});

const setup = (policyOverrides: Partial<PolicyRecord> = {}, executor?: (req: any, ctx: any) => Promise<unknown>) => {
  const store = new MemoryStore();
  store.policies.set('test_action', policy(policyOverrides));
  let clock = new Date('2026-12-13T12:00:00Z');
  const service = new ApprovalService(store, () => clock);
  const calls: number[] = [];
  service.registerExecutor('test_action', executor ?? (async (req, ctx) => {
    calls.push(ctx.actor.id);
    await new Promise((r) => setTimeout(r, 5));
    (ctx.transaction as MemTx).effects.push(`paid:${req.payload.thingId}`);
    return { ok: true, approvers: ctx.approverIds };
  }));
  return { store, service, calls, advance: (hours: number) => { clock = new Date(clock.getTime() + hours * 3_600_000); } };
};

const expectApprovalError = async (promise: Promise<unknown>, status: number) => {
  await expect(promise).rejects.toBeInstanceOf(ApprovalError);
  await promise.catch((e: ApprovalError) => expect(e.statusCode).toBe(status));
};

describe('P6 governance: maker-checker', () => {
  describe('threshold logic', () => {
    it('applies enabled flag, threshold and unknown amounts', () => {
      expect(policyRequiresApproval(null, '10')).toBe(false);
      expect(policyRequiresApproval(policy({ enabled: false }), '1000000')).toBe(false);
      expect(policyRequiresApproval(policy(), '0.01')).toBe(true);
      const t = policy({ thresholdAmount: '1000.00' });
      expect(policyRequiresApproval(t, '999.99')).toBe(false);
      expect(policyRequiresApproval(t, '1000')).toBe(true);
      expect(policyRequiresApproval(t, '-2500')).toBe(true);
      expect(policyRequiresApproval(t, null)).toBe(true);
    });
  });

  describe('submitOrExecute', () => {
    it('executes immediately when the policy is off', async () => {
      const { service, store, calls } = setup({ enabled: false });
      const out = await service.submitOrExecute(submitInput());
      expect(out).toEqual({ executed: true, result: { ok: true, approvers: [] } });
      expect(calls).toEqual([maker.id]);
      expect(store.requests.size).toBe(0);
      expect(store.effects).toEqual(['paid:42']);
    });

    it('executes immediately under the threshold and parks at or above it', async () => {
      const { service, store, calls } = setup({ thresholdAmount: '10000.00' });
      expect((await service.submitOrExecute(submitInput({ amount: '9999.99' }))).executed).toBe(true);
      const parked = await service.submitOrExecute(submitInput({ amount: '10000.00', entityId: 43 }));
      expect(parked.executed).toBe(false);
      if (parked.executed) throw new Error('unreachable');
      expect(parked.request.status).toBe('pending');
      expect(parked.request.payloadHash).toBe(hashPayload(submitInput().payload));
      expect(parked.request.expiresAt.toISOString()).toBe('2026-12-14T12:00:00.000Z');
      expect(calls).toHaveLength(1);
      expect(store.audits.map((a: any) => a.action)).toEqual(['create']);
    });

    it('falls back to the mandatory default policy when the row is missing', async () => {
      const store = new MemoryStore();
      const service = new ApprovalService(store);
      service.registerExecutor('wire_instruction_change', async () => 'done');
      const out = await service.submitOrExecute(submitInput({ actionType: 'wire_instruction_change' }));
      expect(out.executed).toBe(false);
    });

    it('refuses a second pending request for the same action and entity', async () => {
      const { service } = setup();
      await service.submitOrExecute(submitInput());
      await expectApprovalError(service.submitOrExecute(submitInput()), 409);
    });
  });

  describe('approve / reject / cancel invariants', () => {
    const pending = async (ctx: ReturnType<typeof setup>) => {
      const out = await ctx.service.submitOrExecute(submitInput());
      if (out.executed) throw new Error('expected a pending request');
      return out.request.id;
    };

    it('never lets the maker approve their own request', async () => {
      const ctx = setup();
      const id = await pending(ctx);
      await expectApprovalError(ctx.service.approve(id, maker), 403);
      expect(ctx.calls).toHaveLength(0);
      expect(ctx.store.requests.get(id)!.status).toBe('pending');
    });

    it('requires one of the policy roles', async () => {
      const ctx = setup({ approverRoles: ['admin'] });
      const id = await pending(ctx);
      await expectApprovalError(ctx.service.approve(id, checkerB), 403);
      await expectApprovalError(ctx.service.approve(id, { id: 9, role: 'viewer' }), 403);
      const ok = await ctx.service.approve(id, checkerA);
      expect(ok.executed).toBe(true);
    });

    it('counts each approver once and executes when the quorum is reached', async () => {
      const ctx = setup({ requiredApprovals: 2 });
      const id = await pending(ctx);
      const first = await ctx.service.approve(id, checkerA, 'looks right');
      expect(first.executed).toBe(false);
      expect(first.request.status).toBe('pending');
      await expectApprovalError(ctx.service.approve(id, checkerA), 409);
      expect(ctx.calls).toHaveLength(0);
      const second = await ctx.service.approve(id, checkerB);
      expect(second.executed).toBe(true);
      expect(second.request.status).toBe('executed');
      expect(second.result).toEqual({ ok: true, approvers: [checkerA.id, checkerB.id] });
      expect(ctx.calls).toEqual([checkerB.id]);
    });

    it('executes exactly once when two approvers click at the same moment', async () => {
      const ctx = setup();
      const id = await pending(ctx);
      const results = await Promise.allSettled([
        ctx.service.approve(id, checkerA),
        ctx.service.approve(id, checkerB),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(ApprovalError);
      expect(rejected.reason.statusCode).toBe(409);
      expect(ctx.calls).toHaveLength(1);
      expect(ctx.store.effects).toEqual(['paid:42']);
      expect(ctx.store.requests.get(id)!.status).toBe('executed');
    });

    it('leaves the request failed with the error and rolls back executor writes', async () => {
      const ctx = setup({}, async (_req, execCtx) => {
        (execCtx.transaction as MemTx).effects.push('half-applied');
        throw new Error('bank rejected the batch');
      });
      const id = await pending(ctx);
      const out = await ctx.service.approve(id, checkerA);
      expect(out.executed).toBe(false);
      const stored = ctx.store.requests.get(id)!;
      expect(stored.status).toBe('failed');
      expect(stored.executionError).toBe('bank rejected the batch');
      expect(ctx.store.effects).toEqual([]);
      await expectApprovalError(ctx.service.approve(id, checkerB), 409);
    });

    it('refuses to approve an expired request and records it as expired', async () => {
      const ctx = setup({ expiryHours: 1 });
      const id = await pending(ctx);
      ctx.advance(2);
      await expectApprovalError(ctx.service.approve(id, checkerA), 409);
      expect(ctx.store.requests.get(id)!.status).toBe('expired');
      expect(ctx.calls).toHaveLength(0);
    });

    it('refuses to execute a payload that differs from the approved one', async () => {
      const ctx = setup();
      const id = await pending(ctx);
      ctx.store.requests.get(id)!.payload.amount = '5000000.00';
      const out = await ctx.service.approve(id, checkerA);
      expect(out.executed).toBe(false);
      expect(ctx.store.requests.get(id)!.status).toBe('failed');
      expect(ctx.store.requests.get(id)!.executionError).toMatch(/integrity/);
      expect(ctx.calls).toHaveLength(0);
    });

    it('rejects: final, maker excluded, no execution', async () => {
      const ctx = setup();
      const id = await pending(ctx);
      await expectApprovalError(ctx.service.reject(id, maker), 403);
      const out = await ctx.service.reject(id, checkerA, 'wrong account');
      expect(out.request.status).toBe('rejected');
      expect(out.request.decisions[0]).toMatchObject({ userId: checkerA.id, decision: 'rejected', comment: 'wrong account' });
      await expectApprovalError(ctx.service.approve(id, checkerB), 409);
      expect(ctx.calls).toHaveLength(0);
    });

    it('lets only the maker or an admin cancel a pending request', async () => {
      const ctx = setup();
      const id = await pending(ctx);
      await expectApprovalError(ctx.service.cancel(id, checkerB), 403);
      const out = await ctx.service.cancel(id, maker);
      expect(out.request.status).toBe('cancelled');
      await expectApprovalError(ctx.service.cancel(id, maker), 409);
    });

    it('builds the inbox from canDecide', async () => {
      const ctx = setup();
      const id = await pending(ctx);
      const record = ctx.store.requests.get(id)!;
      expect(ctx.service.canDecide(record, maker)).toBe(false);
      expect(ctx.service.canDecide(record, checkerA)).toBe(true);
      expect(ctx.service.canDecide(record, { id: 7, role: 'analyst' })).toBe(false);
    });
  });

  describe('endpoint gate', () => {
    const makeRes = () => {
      const res: any = {};
      res.status = jest.fn(() => res);
      res.json = jest.fn(() => res);
      return res;
    };
    const req = { user: { id: 5, role: 'manager' } } as any;
    afterEach(() => jest.restoreAllMocks());

    it('leaves the endpoint untouched when the policy is off', async () => {
      jest.spyOn(liveService, 'resolvePolicy').mockResolvedValue(policy({ enabled: false }));
      const build = jest.fn();
      const res = makeRes();
      expect(await holdForApproval(req, res, 'journal_entry_post', build)).toBe(false);
      expect(build).not.toHaveBeenCalled();
      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
    });

    it('answers 202 with the request id when approval is required', async () => {
      jest.spyOn(liveService, 'resolvePolicy').mockResolvedValue(policy());
      const create = jest.spyOn(liveService, 'createPendingRequest').mockResolvedValue({ id: 77, status: 'pending' } as any);
      const res = makeRes();
      const handled = await holdForApproval(req, res, 'journal_entry_post', () => ({
        actionType: 'journal_entry_post', entityType: 'journal_entry', entityId: 3, amount: '10', summary: 's', payload: { journalEntryId: 3 },
      }));
      expect(handled).toBe(true);
      expect(create.mock.calls[0][0].maker).toEqual({ id: 5, role: 'manager' });
      expect(res.status).toHaveBeenCalledWith(202);
      expect(res.json.mock.calls[0][0].data).toMatchObject({ approvalRequired: true, approvalRequestId: 77 });
    });

    it('fails closed (503) when the policy cannot be read', async () => {
      jest.spyOn(liveService, 'resolvePolicy').mockRejectedValue(new Error('db down'));
      const res = makeRes();
      expect(await holdForApproval(req, res, 'journal_entry_post', () => null)).toBe(true);
      expect(res.status).toHaveBeenCalledWith(503);
    });
  });
});

describe('P6 governance: audit trail', () => {
  const baseRow = (seq: number, prevHash: string, overrides: Partial<VerifiableRow> = {}): VerifiableRow => {
    const row: VerifiableRow = {
      id: 100 + seq,
      chainSeq: String(seq),
      prevHash,
      entityType: 'journal_entry',
      entityId: seq,
      action: 'update',
      userId: 1,
      fundId: null,
      ipAddress: '127.0.0.1',
      oldValues: null,
      newValues: { amount: '10.00', nested: { b: 2, a: 1 } },
      changes: [],
      metadata: { path: `/api/x/${seq}` },
      riskLevel: 'low',
      complianceRelevant: true,
      description: `row ${seq}`,
      timestamp: new Date(Date.UTC(2026, 11, 13, 12, 0, seq)),
      ...overrides,
    };
    row.hash = computeAuditHash(row);
    return row;
  };
  const chain = (n: number): VerifiableRow[] => {
    const rows: VerifiableRow[] = [];
    let prev = GENESIS_HASH;
    for (let i = 1; i <= n; i += 1) {
      const row = baseRow(i, prev);
      rows.push(row);
      prev = row.hash!;
    }
    return rows;
  };
  const verify = (rows: VerifiableRow[]) => {
    const v = new ChainVerifier();
    for (const row of rows) if (!v.push(row)) break;
    return v;
  };

  it('verifies an intact chain and reports its head', () => {
    const rows = chain(4);
    const v = verify(rows);
    expect(v.broken).toBeNull();
    expect(v.checked).toBe(4);
    expect(v.head).toMatchObject({ chainSeq: 4, auditLogId: 104, hash: rows[3].hash });
  });

  it('hash is independent of JSON key order and stable across DB round trips', () => {
    const row = chain(1)[0];
    const reordered = { ...row, newValues: { nested: { a: 1, b: 2 }, amount: '10.00' }, timestamp: (row.timestamp as Date).toISOString(), chainSeq: Number(row.chainSeq) };
    expect(computeAuditHash(reordered as VerifiableRow)).toBe(row.hash);
    expect(canonicalJson({ b: 1, a: { d: 1, c: undefined } })).toBe('{"a":{"d":1},"b":1}');
  });

  it('pinpoints an edited row', () => {
    const rows = chain(5);
    rows[2] = { ...rows[2], newValues: { amount: '9999.00' } };
    const v = verify(rows);
    expect(v.broken).toMatchObject({ reason: 'hash_mismatch', chainSeq: 3, auditLogId: 103 });
    expect(v.checked).toBe(2);
  });

  it('detects an edited row whose hash was recomputed by the attacker', () => {
    const rows = chain(5);
    const forged = { ...rows[1], description: 'nothing to see' };
    forged.hash = computeAuditHash(forged);
    rows[1] = forged;
    expect(verify(rows).broken).toMatchObject({ reason: 'prev_hash_mismatch', chainSeq: 3, auditLogId: 103 });
  });

  it('pinpoints a deleted row', () => {
    const rows = chain(5);
    rows.splice(1, 1);
    expect(verify(rows).broken).toMatchObject({ reason: 'missing_rows', chainSeq: 2, auditLogId: 103 });
  });

  it('detects deletion of the first rows of the chain', () => {
    expect(verify(chain(3).slice(1)).broken).toMatchObject({ reason: 'missing_rows', chainSeq: 1 });
  });

  it('redacts passwords, tokens, bank details and tax ids before storage', () => {
    const out = sanitizeAuditPayload({
      email: 'a@b.c',
      password: 'hunter2',
      refresh_token: 'xyz',
      investor: { taxId: '123-45-6789', bankDetails: { iban: 'GB33' }, wire: { accountNumber: '000123', routingNumber: '021000021' } },
      list: [{ clientSecret: 's' }],
      amount: '10.00',
    }) as any;
    expect(out).toEqual({
      email: 'a@b.c',
      password: '[REDACTED]',
      refresh_token: '[REDACTED]',
      investor: { taxId: '[REDACTED]', bankDetails: '[REDACTED]', wire: { accountNumber: '[REDACTED]', routingNumber: '[REDACTED]' } },
      list: [{ clientSecret: '[REDACTED]' }],
      amount: '10.00',
    });
  });

  it('masks sensitive payload fields for display, keeping the last 4 of account numbers', () => {
    expect(maskSensitive({ iban: 'GB33BUKB20201555555555', password: 'longpassword', amount: 5 })).toEqual({
      iban: '****5555', password: '[REDACTED]', amount: 5,
    });
  });

  it('builds export/list filters and neutralizes CSV formula injection', () => {
    expect(buildAuditWhere({})).toEqual({});
    const where = buildAuditWhere({ userId: 3, fundId: 9, action: 'approve' }) as any;
    expect(Object.getOwnPropertySymbols(where)).toHaveLength(1);
    const line = toCsvLine({ id: 1, description: '=HYPERLINK("x")', metadata: { a: 1 } });
    expect(line).toContain(`"'=HYPERLINK(""x"")"`);
    expect(line).toContain('"{""a"":1}"');
  });
});

describe('P6 governance: distribution allocations cannot be paid around approval', () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { default: AllocationService } = require('../src/services/AllocationService');
  const { default: DistributionAllocation } = require('../src/models/DistributionAllocation');
  const { default: Commitment } = require('../src/models/Commitment');
  /* eslint-enable @typescript-eslint/no-var-requires */
  afterEach(() => jest.restoreAllMocks());

  it.each(['pending', 'paid', 'cancelled'])('refuses a %s allocation and changes nothing', async (status) => {
    const allocation = { id: 3, status, commitmentId: 1, returnOfCapital: '100.00', update: jest.fn() };
    jest.spyOn(DistributionAllocation, 'findByPk').mockResolvedValue(allocation as any);
    const commitmentLookup = jest.spyOn(Commitment, 'findByPk');
    await expect(new AllocationService().updateDistributionAllocationPayment(3, new Date('2026-12-12'))).rejects.toMatchObject({ statusCode: 409 });
    expect(allocation.update).not.toHaveBeenCalled();
    expect(commitmentLookup).not.toHaveBeenCalled();
  });

  it('pays an approved allocation once and books its return of capital', async () => {
    const allocation = { id: 3, status: 'approved', commitmentId: 1, returnOfCapital: '100.00', update: jest.fn() };
    const commitment = { capitalReturned: '50.00', update: jest.fn() };
    jest.spyOn(DistributionAllocation, 'findByPk').mockResolvedValue(allocation as any);
    jest.spyOn(Commitment, 'findByPk').mockResolvedValue(commitment as any);
    await new AllocationService().updateDistributionAllocationPayment(3, new Date('2026-12-12'));
    expect(allocation.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'paid' }));
    expect(commitment.update).toHaveBeenCalledWith(expect.objectContaining({ capitalReturned: '150' }));
  });
});
