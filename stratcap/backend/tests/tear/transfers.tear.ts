// Tear model for TransferService + CapitalCallService + AllocationService.
// Zero shadow state: observes Commitments, InvestorTransfers, and CapitalAllocations directly.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import { CapitalActivity, Commitment, InvestorTransfer } from '../../src/models';
import CapitalAllocation from '../../src/models/CapitalAllocation';
import transferService from '../../src/services/TransferService';
import CapitalCallService from '../../src/services/CapitalCallService';
import AllocationService from '../../src/services/AllocationService';

type Act =
  | { op: 'createTransfer'; commitmentId: number; toInvestorId: number; pct: '50' | '100' }
  | { op: 'approveTransfer'; id: number }
  | { op: 'completeTransfer'; id: number }
  | { op: 'cancelTransfer'; id: number }
  | { op: 'createCall'; num: number; amount: string }
  | { op: 'approveCall'; id: number }
  | { op: 'pay'; allocationId: number; amount: string };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  commitments: Array<{
    id: number;
    investorId: number;
    status: string;
    amount: string;
    called: string;
    unfunded: string;
  }>;
  transfers: Array<{ id: number; status: string; commitmentId: number }>;
  calls: Array<{ id: number; status: string }>;
  allocations: Array<{ id: number; callId: number; status: string; due: string; paid: string }>;
  totalAllocPaid: string;
}

interface App {
  seed: SeededFund;
  calls: CapitalCallService;
  allocations: AllocationService;
}

const xfer = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    return {
      seed: await seedFund({ commitment1: '600000.00', commitment2: '400000.00' }),
      calls: new CapitalCallService(),
      allocations: new AllocationService(),
    };
  },
  async act(app, a) {
    try {
      if (a.op === 'createTransfer') {
        const t = await transferService.create(
          {
            commitmentId: a.commitmentId,
            transfereeId: a.toInvestorId,
            transferPercentage: a.pct,
            effectiveDate: '2026-06-01',
          },
          app.seed.userId,
        );
        return { ok: true, id: t.id };
      }
      if (a.op === 'approveTransfer') {
        await transferService.approve(a.id, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'completeTransfer') {
        await transferService.complete(a.id);
        return { ok: true };
      }
      if (a.op === 'cancelTransfer') {
        await transferService.cancel(a.id, 'Tear cancel');
        return { ok: true };
      }
      if (a.op === 'createCall') {
        const r = await app.calls.createCapitalCall({
          fundId: app.seed.fundId,
          eventNumber: `CC-X-${a.num}`,
          eventDate: new Date('2026-02-01T00:00:00.000Z'),
          dueDate: new Date('2026-02-15T00:00:00.000Z'),
          description: 'Tear transfer call',
          totalAmount: a.amount,
          baseAmount: a.amount,
          allocationMethod: 'pro_rata',
          createdBy: app.seed.userId,
        });
        return { ok: true, id: r.capitalActivity.id };
      }
      if (a.op === 'approveCall') {
        await app.calls.approveCapitalCall(a.id, app.seed.userId);
        return { ok: true };
      }
      await app.allocations.updateCapitalAllocationPayment(
        a.allocationId,
        { amountReceived: a.amount },
        new Date('2026-02-10T00:00:00.000Z'),
      );
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const commitments = await Commitment.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const transfers = await InvestorTransfer.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const calls = await CapitalActivity.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const allocations = await CapitalAllocation.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const callById = new Map(calls.map((c) => [c.id, c]));
    let totalAllocPaid = new Decimal(0);
    for (const al of allocations) {
      const c = callById.get(al.capitalActivityId);
      if (c && (c.status === 'approved' || c.status === 'completed')) {
        totalAllocPaid = totalAllocPaid.plus(al.paidAmount || 0);
      }
    }
    return {
      commitments: commitments.map((c) => ({
        id: c.id,
        investorId: c.investorEntityId,
        status: c.status,
        amount: new Decimal(c.commitmentAmount).toFixed(2),
        called: new Decimal(c.capitalCalled).toFixed(2),
        unfunded: new Decimal(c.unfundedCommitment).toFixed(2),
      })),
      transfers: transfers.map((t) => ({ id: t.id, status: t.status, commitmentId: t.commitmentId })),
      calls: calls.map((c) => ({ id: c.id, status: c.status })),
      allocations: allocations.map((a) => ({
        id: a.id,
        callId: a.capitalActivityId,
        status: a.status,
        due: new Decimal(a.allocationAmount).toFixed(2),
        paid: new Decimal(a.paidAmount || 0).toFixed(2),
      })),
      totalAllocPaid: totalAllocPaid.toFixed(2),
    };
  },
});

export default test<Act, { seq: number }, { xfer: typeof xfer }>({
  id: 'investor-transfers',
  maxSteps: 10,
  concurrency: 2,
  hosts: { xfer },
  state: () => ({ seq: 1 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.xfer;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'createCall', num: w.state.seq, amount: '200000.00' }, 2),
    ];
    for (const cm of s.commitments) {
      if (cm.status === 'active') {
        const other = cm.investorId === 1 ? 2 : 1;
        out.push(choice<Act>({ op: 'createTransfer', commitmentId: cm.id, toInvestorId: other, pct: '50' }, 3));
        out.push(choice<Act>({ op: 'createTransfer', commitmentId: cm.id, toInvestorId: other, pct: '100' }, 2));
      }
    }
    for (const t of s.transfers.slice(-4)) {
      if (t.status === 'draft') out.push(choice<Act>({ op: 'approveTransfer', id: t.id }, 4));
      if (t.status === 'approved') out.push(choice<Act>({ op: 'completeTransfer', id: t.id }, 4));
      if (t.status === 'draft' || t.status === 'approved') out.push(choice<Act>({ op: 'cancelTransfer', id: t.id }, 1));
    }
    for (const c of s.calls.slice(-2)) {
      if (c.status === 'draft') out.push(choice<Act>({ op: 'approveCall', id: c.id }, 3));
    }
    for (const a of s.allocations.slice(-3)) {
      if (a.status !== 'paid' && a.status !== 'waived') {
        out.push(choice<Act>({ op: 'pay', allocationId: a.id, amount: a.due }, 3));
      }
    }
    return out;
  },
  act(w, a) {
    if (a.op === 'createCall') w.state.seq += 1;
    w.hosts.xfer.send(a);
  },
  check(w) {
    const s = w.snapshots.xfer;
    const activeTotal = s.commitments
      .filter((c) => c.status === 'active')
      .reduce((acc, c) => acc.plus(c.amount), new Decimal(0));
    assert(
      activeTotal.equals('1000000.00'),
      'fund-commitment-total-conserved',
      `active commitment sum=${activeTotal.toFixed(2)} != 1000000.00`,
    );

    const calledTotal = s.commitments.reduce((acc, c) => acc.plus(c.called), new Decimal(0));
    assert(
      calledTotal.equals(s.totalAllocPaid),
      'fund-called-matches-allocations-paid',
      `sum(commitment.capitalCalled)=${calledTotal.toFixed(2)} != sum(alloc.paidAmount)=${s.totalAllocPaid}`,
    );

    for (const c of s.commitments) {
      const amt = new Decimal(c.amount);
      const called = new Decimal(c.called);
      const unf = new Decimal(c.unfunded);
      assert(amt.gte(0) && called.gte(0) && unf.gte(0), 'non-negative-commitment', `commitment ${c.id}: amt=${c.amount} called=${c.called} unf=${c.unfunded}`);
      assert(amt.minus(called).equals(unf), 'unfunded-identity', `commitment ${c.id}: ${c.amount} - ${c.called} != ${c.unfunded}`);
    }
  },
});
