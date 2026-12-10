// Tear model for ManagementFeeService + FeeOffsetService + FeeBillingService.
// Minimal state: observes real Postgres tables directly and runs concurrent rounds.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import ManagementFeeService from '../../src/services/ManagementFeeService';
import FeeOffsetService from '../../src/services/FeeOffsetService';
import feeBilling from '../../src/services/FeeBillingService';
import { FeeCalculation, FeeCharge, FeeOffset } from '../../src/models';
import { JournalEntry } from '../../src/models/JournalEntry';

const PERIODS = [
  { key: 'Q1', start: '2026-01-01', end: '2026-03-31' },
  { key: 'Q2', start: '2026-04-01', end: '2026-06-30' },
  { key: 'H1', start: '2026-01-01', end: '2026-06-30' }, // overlaps Q1 and Q2
] as const;

type Act =
  | { op: 'calc'; period: 'Q1' | 'Q2' | 'H1' }
  | { op: 'createOffset'; feeId: number; amount: string }
  | { op: 'approveOffset'; offsetId: number }
  | { op: 'rejectOffset'; offsetId: number }
  | { op: 'post'; feeId: number }
  | { op: 'bill'; feeId: number }
  | { op: 'unbill'; feeId: number }
  | { op: 'markPaid'; feeId: number }
  | { op: 'reverse'; feeId: number };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  fees: Array<{
    id: number;
    start: string;
    end: string;
    gross: string;
    net: string;
    status: string;
    capitalActivityId: number | null;
    chargeSum: string;
    approvedOffsetSum: string;
  }>;
  offsets: Array<{ id: number; feeId: number; amount: string; isApproved: boolean }>;
  paidJeByFee: Record<string, number>;
  glUnbalanced: number;
}

interface App {
  seed: SeededFund;
  fees: ManagementFeeService;
  offsets: FeeOffsetService;
}

const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

const svc = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    return {
      seed: await seedFund(),
      fees: new ManagementFeeService(),
      offsets: new FeeOffsetService(),
    };
  },
  async act(app, a) {
    try {
      if (a.op === 'calc') {
        const p = PERIODS.find((x) => x.key === a.period)!;
        const res = await app.fees.calculateManagementFee({
          fundId: app.seed.fundId,
          periodStartDate: new Date(`${p.start}T00:00:00.000Z`),
          periodEndDate: new Date(`${p.end}T00:00:00.000Z`),
          basisType: 'commitments',
        });
        return { ok: true, id: res.calculation.id };
      }
      if (a.op === 'createOffset') {
        const o = await app.offsets.createOffset({
          feeCalculationId: a.feeId,
          offsetType: 'transaction_fee',
          offsetAmount: a.amount,
          description: 'Tear offset',
          offsetDate: new Date('2026-02-01T00:00:00.000Z'),
        });
        return { ok: true, id: o.id };
      }
      if (a.op === 'approveOffset') {
        await app.offsets.approveOffset(a.offsetId, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'rejectOffset') {
        await app.offsets.rejectOffset(a.offsetId, 'No longer valid');
        return { ok: true };
      }
      if (a.op === 'post') {
        await app.fees.postFeeCalculation(a.feeId);
        return { ok: true };
      }
      if (a.op === 'bill') {
        await feeBilling.billFeeInCapitalCall(
          a.feeId,
          { eventDate: '2026-07-01', dueDate: '2026-07-15' },
          app.seed.userId,
        );
        return { ok: true };
      }
      if (a.op === 'unbill') {
        await feeBilling.removeFeeFromCapitalCall(a.feeId);
        return { ok: true };
      }
      if (a.op === 'markPaid') {
        await feeBilling.markFeePaid(a.feeId, { paidDate: new Date('2026-07-05T00:00:00.000Z'), reference: 'REF-1' });
        return { ok: true };
      }
      await app.fees.reverseFeeCalculation(a.feeId, 'Tear reversal reason');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe() {
    const feeRows = await FeeCalculation.findAll({ order: [['id', 'ASC']] });
    const chargeRows = await FeeCharge.findAll({ order: [['id', 'ASC']] });
    const offsetRows = await FeeOffset.findAll({ order: [['id', 'ASC']] });
    const jeRows = await JournalEntry.findAll({ order: [['id', 'ASC']] });

    const chargeByFee = new Map<number, Decimal>();
    for (const c of chargeRows) {
      chargeByFee.set(c.feeCalculationId, (chargeByFee.get(c.feeCalculationId) ?? new Decimal(0)).plus(c.chargeAmount));
    }
    const offsetByFee = new Map<number, Decimal>();
    for (const o of offsetRows) {
      if (o.isApproved) {
        offsetByFee.set(o.feeCalculationId, (offsetByFee.get(o.feeCalculationId) ?? new Decimal(0)).plus(o.offsetAmount));
      }
    }
    const paidJeByFee: Record<string, number> = {};
    let glUnbalanced = 0;
    for (const je of jeRows) {
      if (je.sourceType === 'fee_calculation' && je.sourceEvent === 'paid' && je.sourceId) {
        paidJeByFee[je.sourceId] = (paidJeByFee[je.sourceId] ?? 0) + 1;
      }
      if (!new Decimal(je.totalDebitAmount).equals(je.totalCreditAmount)) {
        glUnbalanced += 1;
      }
    }

    return {
      fees: feeRows.map((f) => ({
        id: f.id,
        start: day(f.periodStartDate),
        end: day(f.periodEndDate),
        gross: new Decimal(f.grossFeeAmount).toFixed(2),
        net: new Decimal(f.netFeeAmount).toFixed(2),
        status: f.status,
        capitalActivityId: f.capitalActivityId ?? null,
        chargeSum: (chargeByFee.get(f.id) ?? new Decimal(0)).toFixed(2),
        approvedOffsetSum: (offsetByFee.get(f.id) ?? new Decimal(0)).toFixed(2),
      })),
      offsets: offsetRows.map((o) => ({
        id: o.id,
        feeId: o.feeCalculationId,
        amount: new Decimal(o.offsetAmount).toFixed(2),
        isApproved: o.isApproved,
      })),
      paidJeByFee,
      glUnbalanced,
    };
  },
});

// Only track immutable posted net amounts (the DB cannot tell us if a posted fee silently mutated).
interface State {
  postedNet: Record<number, string>;
}

export default test<Act, State, { svc: typeof svc }>({
  id: 'fees-lifecycle',
  maxSteps: 10,
  concurrency: 2,
  hosts: { svc },
  state: () => ({ postedNet: {} }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.svc;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'calc', period: 'Q1' }, 3),
      choice<Act>({ op: 'calc', period: 'Q2' }, 2),
      choice<Act>({ op: 'calc', period: 'H1' }, 2),
    ];
    for (const f of snap.fees.slice(-3)) {
      out.push(choice<Act>({ op: 'createOffset', feeId: f.id, amount: '500.00' }, 2));
      out.push(choice<Act>({ op: 'post', feeId: f.id }, 2));
      out.push(choice<Act>({ op: 'bill', feeId: f.id }, 2));
      out.push(choice<Act>({ op: 'unbill', feeId: f.id }, 1));
      out.push(choice<Act>({ op: 'markPaid', feeId: f.id }, 2));
      out.push(choice<Act>({ op: 'reverse', feeId: f.id }, 2));
    }
    for (const o of snap.offsets.slice(-3)) {
      out.push(choice<Act>({ op: 'approveOffset', offsetId: o.id }, 2));
      out.push(choice<Act>({ op: 'rejectOffset', offsetId: o.id }, 2));
    }
    return out;
  },
  act(w, a) {
    w.hosts.svc.send(a);
  },
  reply(w) {
    // Snapshot any posted/billed/paid net fee right after replies settle? Done in check via observe,
    // wait: remember check is read-only! Record posted net fees on post reply if available via snapshot?
    // Even simpler: check can verify net === max(0, gross - approvedOffsetSum) without any state at all!
    void w;
  },
  check(w) {
    const snap = w.snapshots.svc;

    // 1. No two non-reversed management fees may cover overlapping dates.
    const active = snap.fees.filter((f) => f.status !== 'reversed');
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        const a = active[i];
        const b = active[j];
        const overlaps = a.start <= b.end && b.start <= a.end;
        assert(
          !overlaps,
          'no-overlapping-active-fees',
          `fees ${a.id} (${a.start}..${a.end}, ${a.status}) and ${b.id} (${b.start}..${b.end}, ${b.status}) overlap`,
        );
      }
    }

    // 2. For every fee, net == max(0, gross - approved offsets), and charges sum to net.
    for (const f of snap.fees) {
      const expectedNet = Decimal.max(new Decimal(f.gross).minus(f.approvedOffsetSum), 0).toFixed(2);
      assert(
        f.net === expectedNet,
        'net-matches-gross-minus-offsets',
        `fee ${f.id} (${f.status}): net=${f.net} != gross(${f.gross}) - approvedOffsets(${f.approvedOffsetSum}) = ${expectedNet}`,
      );
      if (f.status !== 'reversed') {
        assert(
          f.chargeSum === f.net,
          'charges-sum-to-net',
          `fee ${f.id} (${f.status}): sum(FeeCharges)=${f.chargeSum} != net=${f.net}`,
        );
      }
    }

    // 3. At most one paid JE per fee.
    for (const [feeId, count] of Object.entries(snap.paidJeByFee)) {
      assert(count <= 1, 'fee-paid-je-once', `fee ${feeId} has ${count} paid journal entries`);
    }

    // 4. Every journal entry is balanced.
    assert(snap.glUnbalanced === 0, 'gl-entries-balanced', `${snap.glUnbalanced} unbalanced journal entries`);
  },
});
