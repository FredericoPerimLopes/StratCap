// Tear model for CapitalCallService + AllocationService + CommitmentService.
// Zero shadow state: observes Commitments, CapitalActivities, CapitalAllocations, and GL directly.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import { CapitalActivity, Commitment } from '../../src/models';
import CapitalAllocation from '../../src/models/CapitalAllocation';
import { JournalEntry } from '../../src/models/JournalEntry';
import CapitalCallService from '../../src/services/CapitalCallService';
import AllocationService from '../../src/services/AllocationService';
import commitmentService from '../../src/services/CommitmentService';

type Act =
  | { op: 'createCall'; amount: string; num: number }
  | { op: 'approveCall'; id: number }
  | { op: 'pay'; allocationId: number; amount: string }
  | { op: 'completeCall'; id: number }
  | { op: 'cancelCall'; id: number }
  | { op: 'resizeCommitment'; commitmentId: number; amount: string }
  | { op: 'terminateCommitment'; commitmentId: number }
  | { op: 'recalculate'; commitmentId: number };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  commitments: Array<{
    id: number;
    status: string;
    amount: string;
    called: string;
    unfunded: string;
    actualPaidSum: string;
    hasOpenUnpaidApprovedAlloc: boolean;
  }>;
  calls: Array<{
    id: number;
    status: string;
    totalAmount: string;
    allocCount: number;
    unpaidAllocCount: number;
    paidSum: string;
  }>;
  allocations: Array<{
    id: number;
    callId: number;
    commitmentId: number;
    status: string;
    due: string;
    paid: string;
  }>;
  glUnbalanced: number;
}

interface App {
  seed: SeededFund;
  calls: CapitalCallService;
  allocations: AllocationService;
}

const cap = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    return {
      seed: await seedFund({ hardCap: '1200000.00', commitment1: '600000.00', commitment2: '400000.00' }),
      calls: new CapitalCallService(),
      allocations: new AllocationService(),
    };
  },
  async act(app, a) {
    try {
      if (a.op === 'createCall') {
        const res = await app.calls.createCapitalCall({
          fundId: app.seed.fundId,
          eventNumber: `CC-TEAR-${a.num}`,
          eventDate: new Date('2026-03-01T00:00:00.000Z'),
          dueDate: new Date('2026-03-15T00:00:00.000Z'),
          description: 'Tear call',
          totalAmount: a.amount,
          baseAmount: a.amount,
          allocationMethod: 'pro_rata',
          createdBy: app.seed.userId,
        });
        return { ok: true, id: res.capitalActivity.id };
      }
      if (a.op === 'approveCall') {
        await app.calls.approveCapitalCall(a.id, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'pay') {
        await app.allocations.updateCapitalAllocationPayment(
          a.allocationId,
          { amountReceived: a.amount },
          new Date('2026-03-10T00:00:00.000Z'),
        );
        return { ok: true };
      }
      if (a.op === 'completeCall') {
        await app.allocations.completeCapitalActivity(a.id);
        return { ok: true };
      }
      if (a.op === 'cancelCall') {
        await app.allocations.cancelCapitalActivity(a.id, 'Tear cancel');
        return { ok: true };
      }
      if (a.op === 'resizeCommitment') {
        await commitmentService.update(a.commitmentId, { commitmentAmount: a.amount });
        return { ok: true };
      }
      if (a.op === 'terminateCommitment') {
        await commitmentService.update(a.commitmentId, { status: 'terminated' });
        return { ok: true };
      }
      await commitmentService.recalculate(a.commitmentId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const commitments = await Commitment.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const calls = await CapitalActivity.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const allocations = await CapitalAllocation.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const jes = await JournalEntry.findAll({ where: { fundId: app.seed.fundId } });
    const glUnbalanced = jes.filter((j) => !new Decimal(j.totalDebitAmount).equals(j.totalCreditAmount)).length;

    const callById = new Map(calls.map((c) => [c.id, c]));
    const paidByCommitment = new Map<number, Decimal>();
    const openApprovedByCommitment = new Set<number>();

    for (const al of allocations) {
      const call = callById.get(al.capitalActivityId);
      if (call && (call.status === 'approved' || call.status === 'completed')) {
        paidByCommitment.set(
          al.commitmentId,
          (paidByCommitment.get(al.commitmentId) ?? new Decimal(0)).plus(al.paidAmount || 0),
        );
      }
      if (call && call.status === 'approved' && ['pending', 'notified', 'partial'].includes(al.status)) {
        openApprovedByCommitment.add(al.commitmentId);
      }
    }

    return {
      commitments: commitments.map((c) => ({
        id: c.id,
        status: c.status,
        amount: new Decimal(c.commitmentAmount).toFixed(2),
        called: new Decimal(c.capitalCalled).toFixed(2),
        unfunded: new Decimal(c.unfundedCommitment).toFixed(2),
        actualPaidSum: (paidByCommitment.get(c.id) ?? new Decimal(0)).toFixed(2),
        hasOpenUnpaidApprovedAlloc: openApprovedByCommitment.has(c.id),
      })),
      calls: calls.map((c) => {
        const myAllocs = allocations.filter((a) => a.capitalActivityId === c.id);
        return {
          id: c.id,
          status: c.status,
          totalAmount: new Decimal(c.totalAmount).toFixed(2),
          allocCount: myAllocs.length,
          unpaidAllocCount: myAllocs.filter((a) => a.status !== 'paid' && a.status !== 'waived').length,
          paidSum: myAllocs.reduce((acc, a) => acc.plus(a.paidAmount || 0), new Decimal(0)).toFixed(2),
        };
      }),
      allocations: allocations.map((a) => ({
        id: a.id,
        callId: a.capitalActivityId,
        commitmentId: a.commitmentId,
        status: a.status,
        due: new Decimal(a.allocationAmount).toFixed(2),
        paid: new Decimal(a.paidAmount || 0).toFixed(2),
      })),
      glUnbalanced,
    };
  },
});

export default test<Act, { seq: number }, { cap: typeof cap }>({
  id: 'capital-calls-and-commitments',
  maxSteps: 10,
  concurrency: 2,
  hosts: { cap },
  state: () => ({ seq: 1 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.cap;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'createCall', amount: '500000.00', num: w.state.seq }, 3),
      choice<Act>({ op: 'createCall', amount: '600000.00', num: w.state.seq + 100 }, 2),
    ];
    for (const c of s.calls.slice(-3)) {
      if (c.status === 'draft') out.push(choice<Act>({ op: 'approveCall', id: c.id }, 4));
      if (c.status === 'approved') out.push(choice<Act>({ op: 'completeCall', id: c.id }, 2));
      if (c.status === 'draft' || c.status === 'approved') out.push(choice<Act>({ op: 'cancelCall', id: c.id }, 2));
    }
    for (const a of s.allocations.slice(-4)) {
      if (a.status !== 'paid' && a.status !== 'waived') {
        out.push(choice<Act>({ op: 'pay', allocationId: a.id, amount: '200000.00' }, 3));
        out.push(choice<Act>({ op: 'pay', allocationId: a.id, amount: a.due }, 3));
      }
    }
    for (const cm of s.commitments) {
      out.push(choice<Act>({ op: 'resizeCommitment', commitmentId: cm.id, amount: '100000.00' }, 2));
      out.push(choice<Act>({ op: 'terminateCommitment', commitmentId: cm.id }, 2));
      out.push(choice<Act>({ op: 'recalculate', commitmentId: cm.id }, 2));
    }
    return out;
  },
  act(w, a) {
    if (a.op === 'createCall') w.state.seq += 1;
    w.hosts.cap.send(a);
  },
  check(w) {
    const s = w.snapshots.cap;

    for (const a of s.allocations) {
      const due = new Decimal(a.due);
      const paid = new Decimal(a.paid);
      assert(paid.gte(0) && paid.lte(due), 'no-allocation-overpayment', `alloc ${a.id}: paid=${a.paid} due=${a.due}`);
    }

    for (const cm of s.commitments) {
      const amount = new Decimal(cm.amount);
      const called = new Decimal(cm.called);
      const unfunded = new Decimal(cm.unfunded);

      assert(
        cm.called === cm.actualPaidSum,
        'commitment-called-matches-paid',
        `commitment ${cm.id}: capitalCalled=${cm.called} != actualPaidSum=${cm.actualPaidSum}`,
      );
      assert(
        unfunded.gte(0),
        'unfunded-non-negative',
        `commitment ${cm.id}: amount=${cm.amount} called=${cm.called} unfunded=${cm.unfunded}`,
      );
      assert(
        amount.minus(called).equals(unfunded),
        'unfunded-equals-amount-minus-called',
        `commitment ${cm.id}: ${cm.amount} - ${cm.called} != ${cm.unfunded}`,
      );
      if (cm.status === 'terminated') {
        assert(
          !cm.hasOpenUnpaidApprovedAlloc,
          'no-terminated-commitment-with-open-approved-call',
          `commitment ${cm.id} is terminated while having an open unpaid allocation on an approved call`,
        );
      }
    }

    for (const c of s.calls) {
      if (c.status === 'completed') {
        assert(c.unpaidAllocCount === 0, 'completed-call-all-paid', `completed call ${c.id} has ${c.unpaidAllocCount} unpaid allocations`);
      }
      if (c.status === 'cancelled') {
        assert(c.paidSum === '0.00', 'cancelled-call-zero-paid', `cancelled call ${c.id} has paidSum=${c.paidSum}`);
      }
    }

    assert(s.glUnbalanced === 0, 'gl-entries-balanced', `${s.glUnbalanced} unbalanced GL entries`);
  },
});
