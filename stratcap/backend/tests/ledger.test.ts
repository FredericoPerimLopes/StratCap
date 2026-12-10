import { Transaction as FundTransaction } from '../src/models';
import { JournalEntry } from '../src/models/JournalEntry';
import { GLAccount } from '../src/models/GLAccount';
import CapitalAllocation from '../src/models/CapitalAllocation';
import { STARTER_ACCOUNTS } from '../src/services/ledgerCore';
import * as posting from '../src/services/ledgerPosting';
import { Books, balances, draftCall, draftDistribution, entriesFor, expectBalanced, linesOf, newFund, send, signIn } from './ledgerHelpers';

beforeAll(() => signIn('ledger'));

describe('chart of accounts', () => {
  let books: Books;
  beforeAll(async () => { books = await newFund(); });

  it('sets up the starter accounts once, however often it is asked', async () => {
    const first = await send('post', '/general-ledger/accounts/setup', { fundId: books.fundId }).expect(200);
    const own = first.body.data.filter((account: any) => account.fundId === books.fundId);
    expect(own).toHaveLength(STARTER_ACCOUNTS.length);
    expect(own.map((account: any) => account.systemKey)).toEqual(expect.arrayContaining([
      'cash', 'capital_call_receivable', 'investments_at_cost', 'unrealized_gain_loss', 'contributions', 'distributions',
      'distributions_payable', 'management_fee_expense', 'management_fee_payable', 'credit_facility_payable',
      'interest_payable', 'interest_expense', 'credit_facility_fees', 'realized_gain_loss', 'other_income', 'other_expenses',
    ]));
    await send('post', '/general-ledger/accounts/setup', { fundId: books.fundId }).expect(200);
    expect(await GLAccount.count({ where: { fundId: books.fundId } })).toBe(STARTER_ACCOUNTS.length);
    await send('post', '/general-ledger/accounts/setup', { fundId: 999999 }).expect(404);
  });

  it('adds and deactivates accounts, and keeps numbers unique within the fund', async () => {
    const created = await send('post', '/general-ledger/accounts', {
      fundId: books.fundId, accountNumber: '6500', accountName: 'Audit fees', accountType: 'expense', bogus: 'x',
    }).expect(201);
    expect(created.body.data).toMatchObject({ accountNumber: '6500', normalBalance: 'debit', category: 'operating_expenses', isActive: true });
    await send('post', '/general-ledger/accounts', { fundId: books.fundId, accountNumber: '6500', accountName: 'Dup', accountType: 'expense' }).expect(409);
    await send('post', '/general-ledger/accounts', { fundId: books.fundId, accountNumber: '1000', accountName: 'Dup cash', accountType: 'asset' }).expect(409);
    const other = await newFund();
    await send('post', '/general-ledger/accounts', { fundId: other.fundId, accountNumber: '6500', accountName: 'Audit fees', accountType: 'expense' }).expect(201);

    await send('post', `/general-ledger/accounts/${created.body.data.id}/deactivate`).expect(200);
    const listed = await send('get', `/general-ledger/accounts?fundId=${books.fundId}`).expect(200);
    expect(listed.body.data.find((account: any) => account.accountNumber === '6500')).toBeUndefined();
    const all = await send('get', `/general-ledger/accounts?fundId=${books.fundId}&includeInactive=true`).expect(200);
    expect(all.body.data.find((account: any) => account.accountNumber === '6500').isActive).toBe(false);

    const cash: any = await GLAccount.findOne({ where: { fundId: books.fundId, systemKey: 'cash' } });
    const refused = await send('post', `/general-ledger/accounts/${cash.id}/deactivate`).expect(409);
    expect(refused.body.error).toContain('starter account');
  });

  it('lets a viewer read but not write', async () => {
    await send('get', `/general-ledger/accounts?fundId=${books.fundId}`, undefined, 'viewer').expect(200);
    await send('post', '/general-ledger/accounts/setup', { fundId: books.fundId }, 'viewer').expect(403);
    await send('post', '/general-ledger/periods/close', { fundId: books.fundId, month: '2024-01' }, 'viewer').expect(403);
  });
});

describe('a call, its payments, a distribution and its payout', () => {
  let books: Books;
  let call: Awaited<ReturnType<typeof draftCall>>;
  let distribution: Awaited<ReturnType<typeof draftDistribution>>;
  beforeAll(async () => { books = await newFund(); });

  it('posts the receivable when the call is approved, per investor', async () => {
    call = await draftCall(books, 'CC-1', ['600.00', '400.00']);
    expect(await JournalEntry.count({ where: { fundId: books.fundId } })).toBe(0);
    await send('put', `/capital-activities/${call.activity.id}/approve`).expect(200);

    const [entry, ...rest] = await entriesFor('capital_activity', call.activity.id);
    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({ status: 'posted', sourceEvent: 'approved', fundId: books.fundId, entryDate: '2024-02-01' });
    expect(Number(entry.totalDebitAmount)).toBe(1000);
    const [north, south] = books.owners.map((owner) => owner.investorEntityId);
    expect(await linesOf(entry.id)).toEqual([
      { account: 'capital_call_receivable', debit: '600.00', credit: '0.00', investorId: north, investmentId: null },
      { account: 'contributions', debit: '0.00', credit: '600.00', investorId: north, investmentId: null },
      { account: 'capital_call_receivable', debit: '400.00', credit: '0.00', investorId: south, investmentId: null },
      { account: 'contributions', debit: '0.00', credit: '400.00', investorId: south, investmentId: null },
    ]);
    await expectBalanced(entry.id);
  });

  it('does not post twice when the approval posting is retried', async () => {
    await call.activity.reload();
    const again = await posting.capitalCallApproved(call.activity);
    expect(again.created).toBe(false);
    expect(await entriesFor('capital_activity', call.activity.id)).toHaveLength(1);
    await send('put', `/capital-activities/${call.activity.id}/approve`).expect(400);
    expect(await entriesFor('capital_activity', call.activity.id)).toHaveLength(1);
  });

  it('posts cash and a contribution row for each payment received', async () => {
    const [north, south] = call.allocations;
    await send('put', `/capital-allocations/${north.id}/payment`, { amountReceived: '250.00', paidDate: '2024-02-10' }).expect(200);
    await send('put', `/capital-allocations/${north.id}/payment`, { amountReceived: '350.00', paidDate: '2024-02-20' }).expect(200);
    await send('put', `/capital-allocations/${south.id}/payment`, { paidAmount: '400.00', paidDate: '2024-02-25' }).expect(200);

    const entries = await entriesFor('capital_allocation', north.id);
    expect(entries.map((entry) => [entry.sourceEvent, entry.entryDate, Number(entry.totalDebitAmount)])).toEqual([
      ['payment:250.00', '2024-02-10', 250], ['payment:600.00', '2024-02-20', 350],
    ]);
    expect(await linesOf(entries[0].id)).toEqual([
      { account: 'cash', debit: '250.00', credit: '0.00', investorId: north.investorEntityId, investmentId: null },
      { account: 'capital_call_receivable', debit: '0.00', credit: '250.00', investorId: north.investorEntityId, investmentId: null },
    ]);
    for (const entry of entries) await expectBalanced(entry.id);

    const rows = await FundTransaction.findAll({ where: { capitalActivityId: call.activity.id }, order: [['id', 'ASC']] });
    expect(rows.map((row: any) => [row.transactionType, row.direction, row.amount, row.commitmentId])).toEqual([
      ['capital_call', 'debit', '250.00', north.commitmentId],
      ['capital_call', 'debit', '350.00', north.commitmentId],
      ['capital_call', 'debit', '400.00', south.commitmentId],
    ]);
    expect(rows[0].referenceNumber).toBe(entries[0].entryNumber);
    expect(new Date(rows[1].transactionDate).toISOString().slice(0, 10)).toBe('2024-02-20');
  });

  it('does not post a payment twice when its posting is retried', async () => {
    const north: any = await CapitalAllocation.findByPk(call.allocations[0].id);
    const again = await posting.callPaymentReceived(north, '350.00', '2024-02-20');
    expect(again.created).toBe(false);
    expect(await entriesFor('capital_allocation', north.id)).toHaveLength(2);
    expect(await FundTransaction.count({ where: { capitalActivityId: call.activity.id } })).toBe(3);
  });

  it('posts the payable when the distribution is approved and cash when it is paid out', async () => {
    distribution = await draftDistribution(books, 'DIST-1', ['300.00', '200.00'], ['270.00', '200.00']);
    await send('put', `/capital-activities/${distribution.activity.id}/approve`).expect(200);
    const [approved] = await entriesFor('capital_activity', distribution.activity.id);
    const [north, south] = books.owners.map((owner) => owner.investorEntityId);
    expect(approved).toMatchObject({ sourceEvent: 'approved', entryDate: '2024-06-01' });
    expect(await linesOf(approved.id)).toEqual([
      { account: 'distributions', debit: '300.00', credit: '0.00', investorId: north, investmentId: null },
      { account: 'distributions_payable', debit: '0.00', credit: '300.00', investorId: north, investmentId: null },
      { account: 'distributions', debit: '200.00', credit: '0.00', investorId: south, investmentId: null },
      { account: 'distributions_payable', debit: '0.00', credit: '200.00', investorId: south, investmentId: null },
    ]);

    for (const allocation of distribution.allocations) {
      await send('put', `/distribution-allocations/${allocation.id}/payment`, { paymentDate: '2024-06-15' }).expect(200);
    }
    const [paid] = await entriesFor('distribution_allocation', distribution.allocations[0].id);
    expect(paid).toMatchObject({ sourceEvent: 'paid', entryDate: '2024-06-15', status: 'posted' });
    expect(await linesOf(paid.id)).toEqual([
      { account: 'distributions_payable', debit: '300.00', credit: '0.00', investorId: north, investmentId: null },
      { account: 'cash', debit: '0.00', credit: '270.00', investorId: north, investmentId: null },
      { account: 'withholding_payable', debit: '0.00', credit: '30.00', investorId: north, investmentId: null },
    ]);
    await expectBalanced(paid.id);

    const rows = await FundTransaction.findAll({ where: { capitalActivityId: distribution.activity.id }, order: [['id', 'ASC']] });
    expect(rows.map((row: any) => [row.transactionType, row.direction, row.amount])).toEqual([
      ['distribution', 'credit', '300.00'], ['distribution', 'credit', '200.00'],
    ]);

    await distribution.allocations[0].reload();
    expect((await posting.distributionPaid(distribution.allocations[0])).created).toBe(false);
    expect(await entriesFor('distribution_allocation', distribution.allocations[0].id)).toHaveLength(1);
    expect(await FundTransaction.count({ where: { capitalActivityId: distribution.activity.id } })).toBe(2);
  });

  it('nets cash correctly on the trial balance after the whole cycle', async () => {
    const { net, body } = await balances(books.fundId);
    expect(net).toEqual({
      cash: '530.00',
      contributions: '-1000.00',
      distributions: '500.00',
      withholding_payable: '-30.00',
    });
    expect(body).toMatchObject({ totalDebits: '1030.00', totalCredits: '1030.00', balanced: true });
    const cash = body.accounts.find((row: any) => row.accountNumber === '1000');
    expect(cash).toMatchObject({ debitTotal: '1000.00', creditTotal: '470.00', debitBalance: '530.00', creditBalance: '0.00' });

    const midway = await balances(books.fundId, '2024-02-15');
    expect(midway.net).toEqual({ cash: '250.00', capital_call_receivable: '750.00', contributions: '-1000.00' });
    expect(midway.body.balanced).toBe(true);
  });

  it('lists the journal with filters and exports it as CSV', async () => {
    const all = await send('get', `/general-ledger/journal-entries?fundId=${books.fundId}`).expect(200);
    expect(all.body.data.total).toBe(7);
    expect(all.body.data.entries[0].entryDate).toBe('2024-06-15');
    const february = await send('get', `/general-ledger/journal-entries?fundId=${books.fundId}&from=2024-02-10&to=2024-02-29`).expect(200);
    expect(february.body.data.total).toBe(3);
    const capital = await send('get', `/general-ledger/journal-entries?fundId=${books.fundId}&source=capital&status=posted`).expect(200);
    expect(capital.body.data.total).toBe(7);
    const manual = await send('get', `/general-ledger/journal-entries?fundId=${books.fundId}&source=manual`).expect(200);
    expect(manual.body.data.total).toBe(0);

    const one = await send('get', `/general-ledger/journal-entries/${all.body.data.entries[0].id}`).expect(200);
    expect(one.body.data).toMatchObject({ sourceType: 'distribution_allocation', sourceEvent: 'paid' });
    expect(one.body.data.metadata.capitalActivityId).toBe(distribution.activity.id);
    expect(one.body.data.lineItems[0].investorName).toMatch(/^(North|South)/);
    expect(one.body.data.lineItems[0].glAccount.accountNumber).toBe('2000');

    const csv = await send('get', `/general-ledger/journal-entries/export?fundId=${books.fundId}&from=2024-02-01&to=2024-02-01`).expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const rows = csv.text.trim().split('\r\n');
    expect(rows[0]).toBe('Entry,Date,Status,Fund,Source,Source ID,Event,Description,Reference,Line,Account,Account name,Debit,Credit,Investor ID,Investment ID,Line description');
    expect(rows).toHaveLength(5);
    expect(rows[1]).toContain(',2024-02-01,posted,');
    expect(rows[1]).toContain(',capital_activity,');
    expect(rows[1]).toContain(',1100,Capital call receivable,600.00,0.00,');
  });
});

describe('cancelling after approval', () => {
  it('mirrors the approval entry and leaves the original in the ledger', async () => {
    const books = await newFund();
    const { activity } = await draftCall(books, 'CC-X', ['600.00', '400.00']);
    await send('put', `/capital-activities/${activity.id}/approve`).expect(200);
    await send('put', `/capital-activities/${activity.id}/cancel`, { reason: 'Deal fell through' }).expect(200);

    const [original, mirror, ...rest] = await entriesFor('capital_activity', activity.id);
    expect(rest).toHaveLength(0);
    expect(original).toMatchObject({ status: 'reversed', reversalId: mirror.id, sourceEvent: 'approved' });
    expect(mirror).toMatchObject({ status: 'posted', sourceEvent: `reversal:${original.id}` });
    expect(mirror.description).toContain('CC-X cancelled');
    expect(mirror.metadata).toMatchObject({ reversalOf: original.id });
    const swapped = (await linesOf(original.id)).map((line) => ({ ...line, debit: line.credit, credit: line.debit }));
    expect(await linesOf(mirror.id)).toEqual(swapped);
    await expectBalanced(mirror.id);

    const { net, body } = await balances(books.fundId);
    expect(net).toEqual({});
    expect(body.balanced).toBe(true);
  });

  it('sets the chart up once when the first two postings arrive together', async () => {
    const books = await newFund();
    const first = await draftCall(books, 'CC-A', ['10.00', '20.00']);
    const second = await draftCall(books, 'CC-B', ['30.00', '40.00']);
    await Promise.all([first, second].map(({ activity }) => send('put', `/capital-activities/${activity.id}/approve`).expect(200)));
    expect(await GLAccount.count({ where: { fundId: books.fundId } })).toBe(STARTER_ACCOUNTS.length);
    expect(await JournalEntry.count({ where: { fundId: books.fundId } })).toBe(2);
    expect((await balances(books.fundId)).net).toEqual({ capital_call_receivable: '100.00', contributions: '-100.00' });
  });

  it('posts nothing for a draft that is cancelled', async () => {
    const books = await newFund();
    const { activity } = await draftCall(books, 'CC-D', ['10.00', '10.00']);
    await send('put', `/capital-activities/${activity.id}/cancel`, { reason: 'Not needed' }).expect(200);
    expect(await JournalEntry.count({ where: { fundId: books.fundId } })).toBe(0);
  });
});
