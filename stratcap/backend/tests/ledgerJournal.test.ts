import { Transaction as FundTransaction } from '../src/models';
import { JournalEntry } from '../src/models/JournalEntry';
import { GLAccount } from '../src/models/GLAccount';
import { Books, balances, draftCall, entriesFor, linesOf, newFund, send, signIn } from './ledgerHelpers';

beforeAll(() => signIn('journal'));

const accountIds = async (fundId: number): Promise<Record<string, number>> => {
  await send('post', '/general-ledger/accounts/setup', { fundId }).expect(200);
  return Object.fromEntries((await GLAccount.findAll({ where: { fundId } })).map((account) => [account.systemKey!, account.id]));
};

describe('journal entries written by hand', () => {
  let books: Books;
  let accounts: Record<string, number>;
  let draftId: number;
  const body = (amount: string, extra: object = {}) => ({
    fundId: books.fundId, entryDate: '2024-03-15', description: 'Legal fees', reference: 'INV-9',
    lineItems: [
      { glAccountId: accounts.other_expenses, debitAmount: amount, creditAmount: '0' },
      { glAccountId: accounts.cash, debitAmount: '', creditAmount: amount, description: 'Wire' },
    ],
    ...extra,
  });

  beforeAll(async () => {
    books = await newFund();
    accounts = await accountIds(books.fundId);
  });

  it('saves a balanced draft and refuses anything else', async () => {
    const saved = await send('post', '/general-ledger/journal-entries', body('1250.50')).expect(201);
    draftId = saved.body.data.id;
    expect(saved.body.data).toMatchObject({ status: 'draft', sourceType: 'manual', entryDate: '2024-03-15', totalDebitAmount: '1250.5000' });
    expect(saved.body.data.entryNumber).toMatch(/^JE202403-\d{6}$/);

    const lopsided = body('100');
    lopsided.lineItems[1].creditAmount = '99.99';
    const refused = await send('post', '/general-ledger/journal-entries', lopsided).expect(400);
    expect(refused.body.error).toContain('does not balance: debits 100.00, credits 99.99');
    await send('post', '/general-ledger/journal-entries', body('10.005')).expect(400);
    const both = body('10');
    both.lineItems[0].creditAmount = '10';
    await send('post', '/general-ledger/journal-entries', both).expect(400);
    await send('post', '/general-ledger/journal-entries', { ...body('10'), lineItems: [body('10').lineItems[0]] }).expect(400);

    const other = await newFund();
    const foreign = await accountIds(other.fundId);
    const crossed = body('10');
    crossed.lineItems[1].glAccountId = foreign.cash;
    const crossedRefusal = await send('post', '/general-ledger/journal-entries', crossed).expect(400);
    expect(crossedRefusal.body.error).toContain("belongs to another fund's books");
    await send('post', '/general-ledger/journal-entries', body('10'), 'viewer').expect(403);
  });

  it('counts a draft for nothing until it is posted', async () => {
    expect((await balances(books.fundId)).net).toEqual({});
  });

  it('edits a draft, then posts it', async () => {
    const edited = await send('patch', `/general-ledger/journal-entries/${draftId}`, body('900.00', { description: 'Legal fees, corrected' })).expect(200);
    expect(edited.body.data).toMatchObject({ status: 'draft', description: 'Legal fees, corrected', totalDebitAmount: '900.0000' });
    expect(edited.body.data.lineItems).toHaveLength(2);

    const posted = await send('post', `/general-ledger/journal-entries/${draftId}/post`).expect(200);
    expect(posted.body.data.status).toBe('posted');
    expect((await balances(books.fundId)).net).toEqual({ other_expenses: '900.00', cash: '-900.00' });

    await send('patch', `/general-ledger/journal-entries/${draftId}`, body('1.00')).expect(409);
    await send('post', `/general-ledger/journal-entries/${draftId}/post`).expect(409);
    await send('delete', `/general-ledger/journal-entries/${draftId}`).expect(409);
  });

  it('reverses a posted entry with a mirror and never deletes', async () => {
    await send('post', `/general-ledger/journal-entries/${draftId}/reverse`, {}).expect(400);
    const mirror = await send('post', `/general-ledger/journal-entries/${draftId}/reverse`, { reason: 'Booked to the wrong fund', date: '2024-03-20' }).expect(200);
    expect(mirror.body.data).toMatchObject({ status: 'posted', entryDate: '2024-03-20', totalDebitAmount: '900.0000' });
    expect(mirror.body.data.description).toContain('Booked to the wrong fund');
    expect(mirror.body.data.metadata.reversalOf).toBe(draftId);

    const original = await send('get', `/general-ledger/journal-entries/${draftId}`).expect(200);
    expect(original.body.data).toMatchObject({ status: 'reversed', reversalId: mirror.body.data.id, reversalReason: 'Booked to the wrong fund' });
    expect(original.body.data.reversalEntry.entryNumber).toBe(mirror.body.data.entryNumber);
    const swapped = (await linesOf(draftId)).map((line) => ({ ...line, debit: line.credit, credit: line.debit }));
    expect(await linesOf(mirror.body.data.id)).toEqual(swapped);

    expect((await balances(books.fundId)).net).toEqual({});
    expect((await balances(books.fundId, '2024-03-19')).net).toEqual({ other_expenses: '900.00', cash: '-900.00' });
    await send('post', `/general-ledger/journal-entries/${draftId}/reverse`, { reason: 'again' }).expect(409);
    await send('post', `/general-ledger/journal-entries/${mirror.body.data.id}/reverse`, { reason: 'undo' }).expect(409);
    expect(await JournalEntry.count({ where: { fundId: books.fundId } })).toBe(2);
  });

  it('deletes a draft, which was never in the ledger', async () => {
    const draft = await send('post', '/general-ledger/journal-entries', body('5.00')).expect(201);
    await send('post', `/general-ledger/journal-entries/${draft.body.data.id}/reverse`, { reason: 'x' }).expect(409);
    await send('delete', `/general-ledger/journal-entries/${draft.body.data.id}`).expect(200);
    await send('get', `/general-ledger/journal-entries/${draft.body.data.id}`).expect(404);
  });

  it('refuses to deactivate an account that carries a balance', async () => {
    const extra = await send('post', '/general-ledger/accounts', { fundId: books.fundId, accountNumber: '6510', accountName: 'Legal', accountType: 'expense' }).expect(201);
    const entry = body('75.00', { post: true });
    entry.lineItems[0].glAccountId = extra.body.data.id;
    const posted = await send('post', '/general-ledger/journal-entries', entry).expect(201);
    expect(posted.body.data.status).toBe('posted');
    const refused = await send('post', `/general-ledger/accounts/${extra.body.data.id}/deactivate`).expect(409);
    expect(refused.body.error).toContain('has a balance of 75.00');
  });
});

describe('period close', () => {
  let books: Books;
  let accounts: Record<string, number>;
  let call: Awaited<ReturnType<typeof draftCall>>;
  const close = (month: string) => send('post', '/general-ledger/periods/close', { fundId: books.fundId, month });
  const manual = (entryDate: string, post = true) => send('post', '/general-ledger/journal-entries', {
    fundId: books.fundId, entryDate, description: 'Bank charge', post,
    lineItems: [
      { glAccountId: accounts.other_expenses, debitAmount: '20' },
      { glAccountId: accounts.cash, creditAmount: '20' },
    ],
  });

  beforeAll(async () => {
    books = await newFund();
    accounts = await accountIds(books.fundId);
    call = await draftCall(books, 'CC-P', ['600.00', '400.00'], '2024-01-20');
    await send('put', `/capital-activities/${call.activity.id}/approve`).expect(200);
  });

  it('closes a month that has ended, once its drafts are dealt with', async () => {
    const thisMonth = new Date().toISOString().slice(0, 7);
    const early = await close(thisMonth).expect(400);
    expect(early.body.error).toContain('has not ended yet');
    await close('2024-13').expect(400);

    const draft = await manual('2024-02-10', false).expect(201);
    const blocked = await close('2024-02').expect(409);
    expect(blocked.body.error).toContain('1 draft entry is dated on or before 2024-02-29');
    await send('delete', `/general-ledger/journal-entries/${draft.body.data.id}`).expect(200);

    const closed = await close('2024-02').expect(200);
    expect(closed.body.data).toMatchObject({ closedThrough: '2024-02-29' });
    await close('2024-02').expect(409);
    await close('2024-01').expect(409);
    const listed = await send('get', `/general-ledger/periods?fundId=${books.fundId}`).expect(200);
    expect(listed.body.data.closedThrough).toBe('2024-02-29');
    expect(listed.body.data.periods).toHaveLength(1);
  });

  it('refuses an automatic posting dated in the closed period, and undoes the change behind it', async () => {
    const north = call.allocations[0];
    const refused = await send('put', `/capital-allocations/${north.id}/payment`, { amountReceived: '600.00', paidDate: '2024-02-29' }).expect(409);
    expect(refused.body.error).toBe(
      "The fund's books are closed through 2024-02-29, so nothing can be posted dated 2024-02-29. Reopen the period or use a later date."
    );
    await north.reload();
    expect(north.status).toBe('notified');
    expect(north.paidAmount).toBeNull();
    expect(await entriesFor('capital_allocation', north.id)).toHaveLength(0);
    expect(await FundTransaction.count({ where: { capitalActivityId: call.activity.id } })).toBe(0);

    const late = await draftCall(books, 'CC-LATE', ['10.00', '10.00'], '2024-02-15');
    await send('put', `/capital-activities/${late.activity.id}/approve`).expect(409);
    await late.activity.reload();
    expect(late.activity.status).toBe('draft');

    await send('put', `/capital-allocations/${north.id}/payment`, { amountReceived: '600.00', paidDate: '2024-03-01' }).expect(200);
    expect(await entriesFor('capital_allocation', north.id)).toHaveLength(1);
  });

  it('refuses hand-written postings and reversals dated in the closed period', async () => {
    await manual('2024-02-29').expect(409);
    await manual('2024-01-05').expect(409);
    const open = await manual('2024-03-01').expect(201);
    await send('post', `/general-ledger/journal-entries/${open.body.data.id}/reverse`, { reason: 'x', date: '2024-02-29' }).expect(400);

    const draft = await manual('2024-02-20', false).expect(201);
    await send('post', `/general-ledger/journal-entries/${draft.body.data.id}/post`).expect(409);
    await send('delete', `/general-ledger/journal-entries/${draft.body.data.id}`).expect(200);
  });

  it('reopens the latest closed month only', async () => {
    await close('2024-03').expect(200);
    const outOfOrder = await send('post', '/general-ledger/periods/reopen', { fundId: books.fundId, month: '2024-02' }).expect(409);
    expect(outOfOrder.body.error).toContain('Reopen the later months first');
    const reopened = await send('post', '/general-ledger/periods/reopen', { fundId: books.fundId, month: '2024-03' }).expect(200);
    expect(reopened.body.data.closedThrough).toBe('2024-02-29');
    await send('post', '/general-ledger/periods/reopen', { fundId: books.fundId, month: '2024-02' }).expect(200);
    await manual('2024-02-29').expect(201);
    const other = await newFund();
    await send('post', '/general-ledger/periods/reopen', { fundId: other.fundId, month: '2024-02' }).expect(409);
  });
});
