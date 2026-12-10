// Tear model focused on FeeOffsetService (create, approve, reject) racing with ManagementFeeService.post.
// Zero state: checks netFeeAmount vs approved offsets and posted journal entry debit amount directly.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import ManagementFeeService from '../../src/services/ManagementFeeService';
import FeeOffsetService from '../../src/services/FeeOffsetService';
import { FeeCalculation, FeeOffset } from '../../src/models';
import { JournalEntry } from '../../src/models/JournalEntry';

type Act =
  | { op: 'createOffset'; amount: string }
  | { op: 'approveOffset'; offsetId: number }
  | { op: 'rejectOffset'; offsetId: number }
  | { op: 'postFee' };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  feeStatus: string;
  gross: string;
  net: string;
  postedJeAmount: string | null;
  approvedOffsetSum: string;
  offsets: Array<{ id: number; amount: string; isApproved: boolean }>;
}

interface App {
  seed: SeededFund;
  feeId: number;
  fees: ManagementFeeService;
  offsets: FeeOffsetService;
}

const feeOffsets = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    const seed = await seedFund();
    const fees = new ManagementFeeService();
    const offsets = new FeeOffsetService();
    const calc = await fees.calculateManagementFee({
      fundId: seed.fundId,
      periodStartDate: new Date('2026-01-01T00:00:00.000Z'),
      periodEndDate: new Date('2026-03-31T00:00:00.000Z'),
      basisType: 'commitments',
    });
    return { seed, feeId: calc.calculation.id, fees, offsets };
  },
  async act(app, a) {
    try {
      if (a.op === 'createOffset') {
        const o = await app.offsets.createOffset({
          feeCalculationId: app.feeId,
          offsetType: 'transaction_fee',
          offsetAmount: a.amount,
          description: 'Offset',
          offsetDate: new Date('2026-02-01T00:00:00.000Z'),
        });
        return { ok: true, id: o.id };
      }
      if (a.op === 'approveOffset') {
        await app.offsets.approveOffset(a.offsetId, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'rejectOffset') {
        await app.offsets.rejectOffset(a.offsetId, 'Rejected in Tear');
        return { ok: true };
      }
      await app.fees.postFeeCalculation(app.feeId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const f = (await FeeCalculation.findByPk(app.feeId))!;
    const offsets = await FeeOffset.findAll({ where: { feeCalculationId: app.feeId }, order: [['id', 'ASC']] });
    const je = await JournalEntry.findOne({
      where: { sourceType: 'fee_calculation', sourceId: String(app.feeId), sourceEvent: 'posted' },
    });
    const approvedSum = offsets
      .filter((o) => o.isApproved)
      .reduce((acc, o) => acc.plus(o.offsetAmount), new Decimal(0));
    return {
      feeStatus: f.status,
      gross: new Decimal(f.grossFeeAmount).toFixed(2),
      net: new Decimal(f.netFeeAmount).toFixed(2),
      postedJeAmount: je ? new Decimal(je.totalDebitAmount).toFixed(2) : null,
      approvedOffsetSum: approvedSum.toFixed(2),
      offsets: offsets.map((o) => ({
        id: o.id,
        amount: new Decimal(o.offsetAmount).toFixed(2),
        isApproved: o.isApproved,
      })),
    };
  },
});

export default test<Act, Record<string, never>, { feeOffsets: typeof feeOffsets }>({
  id: 'fee-offsets-vs-post',
  maxSteps: 8,
  concurrency: 2,
  hosts: { feeOffsets },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.feeOffsets;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'createOffset', amount: '500.00' }, 3),
      choice<Act>({ op: 'postFee' }, 3),
    ];
    for (const o of s.offsets.slice(-3)) {
      out.push(choice<Act>({ op: 'approveOffset', offsetId: o.id }, 4));
      out.push(choice<Act>({ op: 'rejectOffset', offsetId: o.id }, 3));
    }
    return out;
  },
  act(w, a) {
    w.hosts.feeOffsets.send(a);
  },
  check(w) {
    const s = w.snapshots.feeOffsets;
    // If the fee is posted, the posted journal entry amount must equal the fee's net amount.
    if (s.feeStatus === 'posted' && s.postedJeAmount !== null) {
      assert(
        s.net === s.postedJeAmount,
        'posted-fee-net-matches-ledger-entry',
        `posted fee net=${s.net} != posted journal entry amount=${s.postedJeAmount}`,
      );
    }
    // Fee's net amount must always equal max(0, gross - approved offsets).
    const expectedNet = Decimal.max(new Decimal(s.gross).minus(s.approvedOffsetSum), 0).toFixed(2);
    assert(
      s.net === expectedNet,
      'net-matches-approved-offsets',
      `fee (${s.feeStatus}): net=${s.net} != gross(${s.gross}) - approvedOffsets(${s.approvedOffsetSum}) = ${expectedNet}`,
    );
  },
});
