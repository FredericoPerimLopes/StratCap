// Tear model for GeneralLedgerService: accounts, drafts, posting, reversals, deactivation, and period close.
// Zero state: every invariant is observed directly from Postgres.
import { assert, choice, host, test, type Choice } from '@anomaly/tear/mbt';
import { Decimal } from 'decimal.js';
import { resetDb, seedFund, type SeededFund } from './db';
import gl from '../../src/services/GeneralLedgerService';
import { GLAccount } from '../../src/models/GLAccount';
import { GLPeriodClose } from '../../src/models/GLPeriodClose';
import { JournalEntry, JournalEntryLineItem } from '../../src/models/JournalEntry';

type Act =
  | { op: 'createEntry'; date: '2026-01-15' | '2026-02-15'; amount: string; post: boolean; useCustomAcct: boolean }
  | { op: 'postEntry'; id: number }
  | { op: 'deleteDraft'; id: number }
  | { op: 'reverse'; id: number; date: '2026-01-20' | '2026-02-20' }
  | { op: 'deactivateCustom' }
  | { op: 'activateCustom' }
  | { op: 'closePeriod'; month: '2026-01' | '2026-02' }
  | { op: 'reopenPeriod'; month: '2026-01' | '2026-02' };

type Reply = { ok: true; id?: number } | { ok: false; error: string };

interface Snap {
  tbBalanced: boolean;
  tbDebits: string;
  tbCredits: string;
  customActive: boolean;
  customPostedNet: string;
  customDraftCount: number;
  closedThrough: string | null;
  entries: Array<{
    id: number;
    date: string;
    status: string;
    totalDebit: string;
    totalCredit: string;
    lineDebitSum: string;
    lineCreditSum: string;
    reversalId: number | null;
  }>;
  reversalsPointingTo: Record<number, number>;
}

interface App {
  seed: SeededFund;
  cashAcctId: number;
  customAcctId: number;
}

const day = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

const ledger = host<App, Act, Reply, Snap>({
  async open() {
    await resetDb();
    const seed = await seedFund();
    const accts = await gl.setUpAccounts(seed.fundId);
    const cash = accts.find((a) => a.accountNumber === '1000')!;
    const custom = await gl.createAccount({
      fundId: seed.fundId,
      accountNumber: '6999',
      accountName: 'Tear Misc Expense',
      accountType: 'expense',
    });
    return { seed, cashAcctId: cash.id, customAcctId: custom.id };
  },
  async act(app, a) {
    try {
      if (a.op === 'createEntry') {
        const otherAcct = a.useCustomAcct ? app.customAcctId : app.cashAcctId;
        // Pick two distinct accounts: cash vs custom (or cash vs starter 6000)
        const debitAcct = a.useCustomAcct
          ? app.customAcctId
          : (await GLAccount.findOne({ where: { fundId: app.seed.fundId, accountNumber: '6000' } }))!.id;
        void otherAcct;
        const entry = await gl.createEntry(
          {
            fundId: app.seed.fundId,
            entryDate: a.date,
            description: 'Tear manual entry',
            post: a.post,
            lineItems: [
              { glAccountId: debitAcct, debitAmount: a.amount, creditAmount: '0' },
              { glAccountId: app.cashAcctId, debitAmount: '0', creditAmount: a.amount },
            ],
          },
          app.seed.userId,
        );
        return { ok: true, id: entry.id };
      }
      if (a.op === 'postEntry') {
        await gl.postEntry(a.id, app.seed.userId);
        return { ok: true };
      }
      if (a.op === 'deleteDraft') {
        await gl.deleteDraft(a.id);
        return { ok: true };
      }
      if (a.op === 'reverse') {
        const m = await gl.reverse(a.id, { reason: 'Tear reverse', date: a.date }, app.seed.userId);
        return { ok: true, id: m.id };
      }
      if (a.op === 'deactivateCustom') {
        await gl.setAccountActive(app.customAcctId, false);
        return { ok: true };
      }
      if (a.op === 'activateCustom') {
        await gl.setAccountActive(app.customAcctId, true);
        return { ok: true };
      }
      if (a.op === 'closePeriod') {
        await gl.closePeriod(app.seed.fundId, a.month, app.seed.userId);
        return { ok: true };
      }
      await gl.reopenPeriod(app.seed.fundId, a.month, app.seed.userId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  async observe(app) {
    const tb = await gl.trialBalance({ fundId: app.seed.fundId, asOf: '2026-12-31', includeInactive: true });
    const custom = (await GLAccount.findByPk(app.customAcctId))!;
    const entries = await JournalEntry.findAll({
      where: { fundId: app.seed.fundId },
      include: [{ model: JournalEntryLineItem, as: 'lineItems' }],
      order: [['id', 'ASC']],
    });
    const closedRows = await GLPeriodClose.findAll({
      where: { fundId: app.seed.fundId, status: 'closed' },
      order: [['periodEnd', 'DESC']],
    });

    let customPostedNet = new Decimal(0);
    let customDraftCount = 0;
    const reversalsPointingTo: Record<number, number> = {};

    const entrySnaps = entries.map((e) => {
      let lineDebitSum = new Decimal(0);
      let lineCreditSum = new Decimal(0);
      for (const l of e.lineItems || []) {
        lineDebitSum = lineDebitSum.plus(l.debitAmount);
        lineCreditSum = lineCreditSum.plus(l.creditAmount);
        if (l.glAccountId === app.customAcctId) {
          if (e.status === 'draft') customDraftCount += 1;
          else customPostedNet = customPostedNet.plus(l.debitAmount).minus(l.creditAmount);
        }
      }
      if (e.reversalId) {
        reversalsPointingTo[e.reversalId] = (reversalsPointingTo[e.reversalId] ?? 0) + 1;
      }
      return {
        id: e.id,
        date: day(e.entryDate),
        status: e.status,
        totalDebit: new Decimal(e.totalDebitAmount).toFixed(2),
        totalCredit: new Decimal(e.totalCreditAmount).toFixed(2),
        lineDebitSum: lineDebitSum.toFixed(2),
        lineCreditSum: lineCreditSum.toFixed(2),
        reversalId: e.reversalId ?? null,
      };
    });

    return {
      tbBalanced: tb.balanced,
      tbDebits: tb.totalDebits,
      tbCredits: tb.totalCredits,
      customActive: custom.isActive,
      customPostedNet: customPostedNet.toFixed(2),
      customDraftCount,
      closedThrough: closedRows[0] ? day(closedRows[0].periodEnd) : null,
      entries: entrySnaps,
      reversalsPointingTo,
    };
  },
});

export default test<Act, Record<string, never>, { ledger: typeof ledger }>({
  id: 'general-ledger',
  maxSteps: 10,
  concurrency: 2,
  hosts: { ledger },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.ledger;
    const out: Choice<Act>[] = [
      choice<Act>({ op: 'createEntry', date: '2026-01-15', amount: '100.00', post: false, useCustomAcct: true }, 3),
      choice<Act>({ op: 'createEntry', date: '2026-01-15', amount: '100.00', post: true, useCustomAcct: true }, 3),
      choice<Act>({ op: 'createEntry', date: '2026-02-15', amount: '50.00', post: true, useCustomAcct: false }, 2),
      choice<Act>({ op: 'deactivateCustom' }, 3),
      choice<Act>({ op: 'activateCustom' }, 1),
      choice<Act>({ op: 'closePeriod', month: '2026-01' }, 3),
      choice<Act>({ op: 'closePeriod', month: '2026-02' }, 1),
      choice<Act>({ op: 'reopenPeriod', month: '2026-01' }, 1),
    ];
    for (const e of snap.entries.slice(-3)) {
      out.push(choice<Act>({ op: 'postEntry', id: e.id }, 2));
      out.push(choice<Act>({ op: 'deleteDraft', id: e.id }, 1));
      out.push(choice<Act>({ op: 'reverse', id: e.id, date: '2026-02-20' }, 2));
    }
    return out;
  },
  act(w, a) {
    w.hosts.ledger.send(a);
  },
  check(w) {
    const s = w.snapshots.ledger;

    assert(s.tbBalanced, 'trial-balance-balanced', `debits=${s.tbDebits} credits=${s.tbCredits}`);

    // An inactive account must have 0 net posted balance and 0 draft lines referencing it.
    if (!s.customActive) {
      assert(
        s.customPostedNet === '0.00' && s.customDraftCount === 0,
        'inactive-account-has-no-balance-or-drafts',
        `custom account is inactive while postedNet=${s.customPostedNet} drafts=${s.customDraftCount}`,
      );
    }

    for (const e of s.entries) {
      assert(
        e.totalDebit === e.totalCredit && e.totalDebit === e.lineDebitSum && e.totalCredit === e.lineCreditSum,
        'entry-lines-balanced',
        `entry ${e.id} totals (${e.totalDebit}/${e.totalCredit}) vs lines (${e.lineDebitSum}/${e.lineCreditSum})`,
      );
      if (e.status === 'reversed') {
        assert(e.reversalId !== null, 'reversed-entry-has-mirror', `reversed entry ${e.id} missing reversalId`);
      }
    }
  },
});
