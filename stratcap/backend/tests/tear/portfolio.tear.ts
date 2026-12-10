// Tear model for PortfolioService: create, update, valuation, realization, write_off, remove.
// Zero shadow state: observes Investment, InvestmentEvent, portfolioAsOf, and GL directly.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import { Investment } from '../../src/models';
import InvestmentEvent from '../../src/models/InvestmentEvent';
import { JournalEntry } from '../../src/models/JournalEntry';
import portfolio from '../../src/services/PortfolioService';

type Act =
  | { op: 'create'; code: string; cost: string; date: '2026-01-10' }
  | { op: 'valuation'; id: number; date: '2026-02-01' | '2026-03-01'; value: string }
  | { op: 'realization'; id: number; date: '2026-02-01' | '2026-03-01'; proceeds: string; remaining: string }
  | { op: 'writeOff'; id: number; date: '2026-03-01' }
  | { op: 'update'; id: number; cost: string }
  | { op: 'remove'; id: number };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  investments: Array<{
    id: number;
    status: string;
    cost: string;
    unrealized: string;
    realized: string;
    total: string;
    eventDates: string[];
    eventTypes: string[];
  }>;
  asOfCost: string;
  asOfUnrealized: string;
  asOfRealized: string;
  glUnbalanced: number;
}

interface App {
  seed: SeededFund;
}

const pf = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    return { seed: await seedFund() };
  },
  async act(app, a) {
    try {
      if (a.op === 'create') {
        const inv = await portfolio.create({
          fundId: app.seed.fundId,
          name: `Deal ${a.code}`,
          code: a.code,
          investmentType: 'equity',
          investmentDate: a.date,
          initialCost: a.cost,
        });
        return { ok: true, id: inv.id };
      }
      if (a.op === 'valuation') {
        await portfolio.record(a.id, 'valuation', { date: a.date, value: a.value }, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'realization') {
        await portfolio.record(
          a.id,
          'realization',
          { date: a.date, proceeds: a.proceeds, remainingValue: a.remaining },
          app.seed.userId,
        );
        return { ok: true };
      }
      if (a.op === 'writeOff') {
        await portfolio.record(a.id, 'write_off', { date: a.date }, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'update') {
        await portfolio.update(a.id, { initialCost: a.cost });
        return { ok: true };
      }
      await portfolio.remove(a.id);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const invs = await Investment.findAll({ where: { fundId: app.seed.fundId }, order: [['id', 'ASC']] });
    const events = await InvestmentEvent.findAll({ where: { fundId: app.seed.fundId }, order: [['eventDate', 'ASC'], ['id', 'ASC']] });
    const asOf = await portfolio.portfolioAsOf(app.seed.fundId, '2026-12-31');
    const jes = await JournalEntry.findAll({ where: { fundId: app.seed.fundId } });
    const glUnbalanced = jes.filter((j) => !new Decimal(j.totalDebitAmount).equals(j.totalCreditAmount)).length;

    return {
      investments: invs.map((inv) => {
        const mine = events.filter((e) => e.investmentId === inv.id);
        return {
          id: inv.id,
          status: inv.status,
          cost: new Decimal(inv.initialCost).toFixed(2),
          unrealized: new Decimal(inv.unrealizedValue).toFixed(2),
          realized: new Decimal(inv.realizedValue).toFixed(2),
          total: new Decimal(inv.totalValue).toFixed(2),
          eventDates: mine.map((e) => e.eventDate),
          eventTypes: mine.map((e) => e.eventType),
        };
      }),
      asOfCost: new Decimal(asOf.cost).toFixed(2),
      asOfUnrealized: new Decimal(asOf.unrealized).toFixed(2),
      asOfRealized: new Decimal(asOf.realized).toFixed(2),
      glUnbalanced,
    };
  },
});

export default test<Act, { seq: number }, { pf: typeof pf }>({
  id: 'portfolio-events',
  maxSteps: 10,
  concurrency: 2,
  hosts: { pf },
  state: () => ({ seq: 1 }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.pf;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'create', code: `D${w.state.seq}`, cost: '100000.00', date: '2026-01-10' }, 3),
    ];
    for (const inv of s.investments.slice(-2)) {
      out.push(choice<Act>({ op: 'valuation', id: inv.id, date: '2026-02-01', value: '150000.00' }, 3));
      out.push(choice<Act>({ op: 'valuation', id: inv.id, date: '2026-03-01', value: '180000.00' }, 2));
      out.push(choice<Act>({ op: 'realization', id: inv.id, date: '2026-02-01', proceeds: '60000.00', remaining: '90000.00' }, 2));
      out.push(choice<Act>({ op: 'realization', id: inv.id, date: '2026-03-01', proceeds: '180000.00', remaining: '0.00' }, 2));
      out.push(choice<Act>({ op: 'writeOff', id: inv.id, date: '2026-03-01' }, 2));
      out.push(choice<Act>({ op: 'update', id: inv.id, cost: '120000.00' }, 1));
      out.push(choice<Act>({ op: 'remove', id: inv.id }, 1));
    }
    return out;
  },
  act(w, a) {
    if (a.op === 'create') w.state.seq += 1;
    w.hosts.pf.send(a);
  },
  check(w) {
    const s = w.snapshots.pf;
    let sumCost = new Decimal(0);
    let sumUnrealized = new Decimal(0);
    let sumRealized = new Decimal(0);

    for (const inv of s.investments) {
      sumCost = sumCost.plus(inv.cost);
      sumUnrealized = sumUnrealized.plus(inv.unrealized);
      sumRealized = sumRealized.plus(inv.realized);

      assert(
        new Decimal(inv.unrealized).plus(inv.realized).equals(inv.total),
        'total-equals-unrealized-plus-realized',
        `inv ${inv.id}: ${inv.unrealized} + ${inv.realized} != ${inv.total}`,
      );
      if (inv.status === 'fully_exited' || inv.status === 'written_off') {
        assert(inv.unrealized === '0.00', 'terminal-zero-unrealized', `inv ${inv.id} is ${inv.status} with unrealized=${inv.unrealized}`);
      }
      // Events must be monotonically non-decreasing in date and have at most one terminal event at the end.
      for (let i = 1; i < inv.eventDates.length; i += 1) {
        assert(
          inv.eventDates[i] >= inv.eventDates[i - 1],
          'events-in-date-order',
          `inv ${inv.id} out-of-order dates: ${inv.eventDates.join(', ')}`,
        );
      }
      const writeOffIdx = inv.eventTypes.indexOf('write_off');
      if (writeOffIdx !== -1) {
        assert(
          writeOffIdx === inv.eventTypes.length - 1,
          'no-events-after-write-off',
          `inv ${inv.id} has events after write_off: ${inv.eventTypes.join(', ')}`,
        );
      }
    }

    assert(sumCost.toFixed(2) === s.asOfCost, 'asof-cost-matches', `sum=${sumCost.toFixed(2)} asOf=${s.asOfCost}`);
    assert(sumUnrealized.toFixed(2) === s.asOfUnrealized, 'asof-unrealized-matches', `sum=${sumUnrealized.toFixed(2)} asOf=${s.asOfUnrealized}`);
    assert(sumRealized.toFixed(2) === s.asOfRealized, 'asof-realized-matches', `sum=${sumRealized.toFixed(2)} asOf=${s.asOfRealized}`);
    assert(s.glUnbalanced === 0, 'gl-entries-balanced', `${s.glUnbalanced} unbalanced GL entries`);
  },
});
