// Tear model for CreditFacilityService + DrawdownService + PaydownService.
// Zero state: observes facility balances, drawdowns, paydowns, and GL directly from Postgres.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import { sequelize } from '../../src/models';
import { CreditFacility } from '../../src/models/CreditFacility';
import { CreditDrawdown } from '../../src/models/CreditDrawdown';
import { CreditPaydown } from '../../src/models/CreditPaydown';
import { JournalEntry } from '../../src/models/JournalEntry';
import { CreditFacilityService } from '../../src/services/CreditFacilityService';
import { DrawdownService } from '../../src/services/DrawdownService';
import { PaydownService } from '../../src/services/PaydownService';

type Act =
  | { op: 'requestDraw'; amount: string }
  | { op: 'approveDraw'; id: number }
  | { op: 'fundDraw'; id: number; date: '2026-02-01' | '2026-03-01' }
  | { op: 'cancelDraw'; id: number }
  | { op: 'initPaydown'; amount: string; date: '2026-03-01' | '2026-04-01' }
  | { op: 'processPaydown'; id: number }
  | { op: 'updateCommitment'; amount: string }
  | { op: 'terminate'; date: '2026-04-01' };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  status: string;
  totalCommitment: string;
  outstanding: string;
  available: string;
  drawdowns: Array<{ id: number; status: string; amount: string }>;
  paydowns: Array<{
    id: number;
    status: string;
    amount: string;
    principal: string;
    interest: string;
    fees: string;
  }>;
  glUnbalanced: number;
}

interface App {
  seed: SeededFund;
  facilityId: number;
  facilities: CreditFacilityService;
  drawdowns: DrawdownService;
  paydowns: PaydownService;
}

const credit = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    const seed = await seedFund();
    const facilities = new CreditFacilityService();
    const facility = await sequelize.transaction((t) =>
      facilities.createFacility(
        {
          fundId: seed.fundId,
          facilityName: 'Tear Sub Line',
          lender: 'Tear Bank',
          facilityType: 'subscription_line',
          totalCommitment: '100000.00',
          interestRate: '0.0600',
          rateType: 'fixed',
          commitmentFeeRate: '0.0025',
          upfrontFeeRate: '0.0025',
          effectiveDate: new Date('2026-01-15T00:00:00.000Z'),
          maturityDate: new Date('2029-01-15T00:00:00.000Z'),
          borrowingBaseRequired: false,
        },
        t,
      ),
    );
    return {
      seed,
      facilityId: facility.id,
      facilities,
      drawdowns: new DrawdownService(),
      paydowns: new PaydownService(),
    };
  },
  async act(app, a) {
    try {
      if (a.op === 'requestDraw') {
        const d = await sequelize.transaction((t) =>
          app.drawdowns.requestDrawdown(
            {
              facilityId: app.facilityId,
              requestedBy: app.seed.userId,
              drawdownAmount: a.amount,
              purpose: 'Tear draw',
            },
            t,
          ),
        );
        return { ok: true, id: d.id };
      }
      if (a.op === 'approveDraw') {
        await sequelize.transaction((t) => app.drawdowns.approveDrawdown(a.id, app.seed.userId, undefined, t));
        return { ok: true };
      }
      if (a.op === 'fundDraw') {
        await sequelize.transaction((t) =>
          app.drawdowns.fundDrawdown(a.id, app.seed.userId, { fundingDate: new Date(`${a.date}T00:00:00.000Z`) }, t),
        );
        return { ok: true };
      }
      if (a.op === 'cancelDraw') {
        await sequelize.transaction((t) => app.drawdowns.cancelDrawdown(a.id, app.seed.userId, t));
        return { ok: true };
      }
      if (a.op === 'initPaydown') {
        const p = await sequelize.transaction((t) =>
          app.paydowns.initiatePaydown(
            {
              facilityId: app.facilityId,
              initiatedBy: app.seed.userId,
              paydownAmount: a.amount,
              paymentDate: new Date(`${a.date}T00:00:00.000Z`),
              paydownType: 'voluntary',
              paymentMethod: 'wire',
            },
            t,
          ),
        );
        return { ok: true, id: p.id };
      }
      if (a.op === 'processPaydown') {
        await sequelize.transaction((t) => app.paydowns.processPaydown(a.id, app.seed.userId, 'PAY-REF', t));
        return { ok: true };
      }
      if (a.op === 'updateCommitment') {
        await sequelize.transaction((t) =>
          app.facilities.updateFacility(app.facilityId, { totalCommitment: a.amount }, t),
        );
        return { ok: true };
      }
      await sequelize.transaction((t) =>
        app.facilities.terminateFacility(app.facilityId, new Date(`${a.date}T00:00:00.000Z`), 'Done', t),
      );
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const f = (await CreditFacility.findByPk(app.facilityId))!;
    const drawdowns = await CreditDrawdown.findAll({ where: { facilityId: app.facilityId }, order: [['id', 'ASC']] });
    const paydowns = await CreditPaydown.findAll({ where: { facilityId: app.facilityId }, order: [['id', 'ASC']] });
    const jes = await JournalEntry.findAll({ where: { fundId: app.seed.fundId } });
    const glUnbalanced = jes.filter((j) => !new Decimal(j.totalDebitAmount).equals(j.totalCreditAmount)).length;
    return {
      status: f.facilityStatus,
      totalCommitment: new Decimal(f.totalCommitment).toFixed(2),
      outstanding: new Decimal(f.outstandingBalance).toFixed(2),
      available: new Decimal(f.availableAmount).toFixed(2),
      drawdowns: drawdowns.map((d) => ({
        id: d.id,
        status: d.status,
        amount: new Decimal(d.drawdownAmount).toFixed(2),
      })),
      paydowns: paydowns.map((p) => ({
        id: p.id,
        status: p.status,
        amount: new Decimal(p.paydownAmount).toFixed(2),
        principal: new Decimal(p.principalAmount).toFixed(2),
        interest: new Decimal(p.interestAmount).toFixed(2),
        fees: new Decimal(p.feesAmount).toFixed(2),
      })),
      glUnbalanced,
    };
  },
});

export default test<Act, Record<string, never>, { credit: typeof credit }>({
  id: 'credit-facility',
  maxSteps: 10,
  concurrency: 2,
  hosts: { credit },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.credit;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'requestDraw', amount: '60000.00' }, 3),
      choice<Act>({ op: 'requestDraw', amount: '50000.00' }, 2),
      choice<Act>({ op: 'initPaydown', amount: '40000.00', date: '2026-03-01' }, 2),
      choice<Act>({ op: 'initPaydown', amount: '90000.00', date: '2026-04-01' }, 2),
      choice<Act>({ op: 'updateCommitment', amount: '80000.00' }, 1),
      choice<Act>({ op: 'updateCommitment', amount: '120000.00' }, 1),
      choice<Act>({ op: 'terminate', date: '2026-04-01' }, 1),
    ];
    for (const d of s.drawdowns.slice(-3)) {
      if (d.status === 'pending') out.push(choice<Act>({ op: 'approveDraw', id: d.id }, 3));
      if (d.status === 'approved') {
        out.push(choice<Act>({ op: 'fundDraw', id: d.id, date: '2026-02-01' }, 3));
        out.push(choice<Act>({ op: 'fundDraw', id: d.id, date: '2026-03-01' }, 2));
      }
      if (d.status === 'pending' || d.status === 'approved') {
        out.push(choice<Act>({ op: 'cancelDraw', id: d.id }, 1));
      }
    }
    for (const p of s.paydowns.slice(-3)) {
      if (p.status === 'pending') out.push(choice<Act>({ op: 'processPaydown', id: p.id }, 3));
    }
    return out;
  },
  act(w, a) {
    w.hosts.credit.send(a);
  },
  check(w) {
    const s = w.snapshots.credit;
    const total = new Decimal(s.totalCommitment);
    const out = new Decimal(s.outstanding);
    const avail = new Decimal(s.available);

    assert(out.gte(0) && out.lte(total), 'outstanding-in-bounds', `outstanding=${s.outstanding} total=${s.totalCommitment}`);
    assert(out.plus(avail).equals(total), 'outstanding-plus-available-eq-total', `${s.outstanding} + ${s.available} != ${s.totalCommitment}`);

    const fundedSum = s.drawdowns
      .filter((d) => d.status === 'funded')
      .reduce((acc, d) => acc.plus(d.amount), new Decimal(0));
    const principalSum = s.paydowns
      .filter((p) => p.status === 'completed')
      .reduce((acc, p) => acc.plus(p.principal), new Decimal(0));
    assert(
      fundedSum.minus(principalSum).equals(out),
      'outstanding-matches-ledger',
      `funded(${fundedSum.toFixed(2)}) - principal(${principalSum.toFixed(2)}) != outstanding(${s.outstanding})`,
    );

    for (const p of s.paydowns) {
      if (p.status === 'completed') {
        const sum = new Decimal(p.principal).plus(p.interest).plus(p.fees);
        assert(
          sum.equals(p.amount),
          'paydown-split-equals-amount',
          `paydown ${p.id}: principal(${p.principal}) + interest(${p.interest}) + fees(${p.fees}) = ${sum.toFixed(2)} != ${p.amount}`,
        );
      }
    }

    if (s.status === 'terminated') {
      assert(out.isZero(), 'terminated-zero-outstanding', `terminated with outstanding=${s.outstanding}`);
    }

    assert(s.glUnbalanced === 0, 'gl-entries-balanced', `${s.glUnbalanced} unbalanced GL entries`);
  },
});
