import { GeneralLedgerService } from '../src/services/GeneralLedgerService';
import { JournalEntry } from '../src/models/JournalEntry';
import { NotificationQueue, User, sequelize } from '../src/models';
import { LIFECYCLES } from '../src/models/lifecycles';
import { claimBatch, deadLetterExpiredFinalAttempts, enqueueEmail, markFailed, markSent } from '../src/services/notifications/outbox';
import { defineMachine } from '../src/utils/stateMachine';

// Needs Postgres: the refusal comes from the database layer, so it is proven against real rows.
describe('status changes are checked by the database layer', () => {
  const gl = new GeneralLedgerService();
  let userId: number;
  let entryId: number;

  beforeEach(async () => {
    await sequelize.query('TRUNCATE TABLE "JournalEntryLineItems", "JournalEntries", "GLAccounts", "Users" RESTART IDENTITY CASCADE');
    const user = await User.create({ email: 'lifecycle@example.com', password: 'password123', firstName: 'Life', lastName: 'Cycle', role: 'admin', isActive: true });
    userId = user.id;
    const cash = await gl.createGLAccount({ accountNumber: '1000', accountName: 'Cash', accountType: 'asset', category: 'current_assets' }, userId);
    const expense = await gl.createGLAccount({ accountNumber: '5000', accountName: 'Expenses', accountType: 'expense', category: 'operating_expenses' }, userId);
    const entry = await gl.createJournalEntry({
      entryDate: new Date(),
      description: 'Office supplies',
      sourceType: 'manual',
      lineItems: [
        { glAccountId: expense.id, debitAmount: '500.00', creditAmount: '0.00' },
        { glAccountId: cash.id, debitAmount: '0.00', creditAmount: '500.00' },
      ],
    }, userId);
    entryId = entry.id;
  });

  const statusInDatabase = async () => (await JournalEntry.findByPk(entryId))!.status;

  it('refuses record.update with a change the table does not list', async () => {
    const entry = (await JournalEntry.findByPk(entryId))!;
    await expect(entry.update({ status: 'reversed' })).rejects.toThrow('Cannot move a journal entry from draft to reversed. From draft it can go to: posted.');
    expect(await statusInDatabase()).toBe('draft');
  });

  it('refuses the same change written as an assignment and a save', async () => {
    const entry = (await JournalEntry.findByPk(entryId))!;
    entry.status = 'reversed';
    await expect(entry.save()).rejects.toMatchObject({ name: 'IllegalTransitionError', statusCode: 409 });
    expect(await statusInDatabase()).toBe('draft');
  });

  it('refuses it on a record loaded without its status', async () => {
    const entry = (await JournalEntry.findByPk(entryId, { attributes: ['id'] }))!;
    await expect(entry.update({ status: 'reversed' })).rejects.toThrow('Cannot move a journal entry from draft to reversed');
    expect(await statusInDatabase()).toBe('draft');
  });

  it('refuses it as a bulk update', async () => {
    await expect(JournalEntry.update({ status: 'reversed' }, { where: { id: entryId } })).rejects.toThrow('Cannot move a journal entry from draft to reversed');
    expect(await statusInDatabase()).toBe('draft');
  });

  it('lets the service post and then reverse the entry, and refuses to reopen it', async () => {
    await gl.postJournalEntry(entryId, userId);
    expect(await statusInDatabase()).toBe('posted');
    await gl.reverseJournalEntry(entryId, 'Entered twice', userId);
    expect(await statusInDatabase()).toBe('reversed');
    await expect(JournalEntry.update({ status: 'draft' }, { where: { id: entryId } })).rejects.toThrow('reversed is final');
  });

  it('still lets a record change its other columns', async () => {
    const entry = (await JournalEntry.findByPk(entryId))!;
    await entry.update({ description: 'Office supplies, March' });
    expect((await JournalEntry.findByPk(entryId))!.description).toBe('Office supplies, March');
  });
});

// The outbox claims and finishes rows with raw SQL, which the hooks do not see: each statement
// checks its change against the table itself before it runs.
describe('the notification outbox checks its raw SQL against the table', () => {
  let rowId: number;
  const statusOf = async () => (await NotificationQueue.findByPk(rowId))!.status;

  beforeEach(async () => {
    await sequelize.query('TRUNCATE TABLE "NotificationQueue", "Users" RESTART IDENTITY CASCADE');
    const user = await User.create({ email: 'outbox@example.com', password: 'password123', firstName: 'Out', lastName: 'Box', role: 'admin', isActive: true });
    const { row } = await enqueueEmail({ recipientId: user.id, recipientType: 'user', toEmail: 'lp@example.com', subject: 'Notice', text: 'Hello', createdBy: user.id });
    rowId = row.id;
  });

  afterEach(() => jest.restoreAllMocks());

  it('claims, fails, reclaims, sends and dead-letters through the checked statements', async () => {
    const [claimed] = await claimBatch('w1', 10, 60_000);
    expect(claimed.id).toBe(rowId);
    expect(await statusOf()).toBe('processing');
    await expect(markFailed(claimed, 'w1', 'smtp down')).resolves.toMatchObject({ state: 'retrying' });
    expect(await statusOf()).toBe('failed');

    await NotificationQueue.update({ nextAttemptAt: new Date(Date.now() - 1000) }, { where: { id: rowId } });
    expect((await claimBatch('w2', 10, 60_000)).map((r) => r.id)).toEqual([rowId]);
    expect(await markSent(rowId, 'w2', { messageId: 'm1' })).toBe(true);
    expect(await statusOf()).toBe('sent');
    expect(await claimBatch('w3', 10, 60_000)).toEqual([]);

    await expect(NotificationQueue.update({ status: 'failed' }, { where: { id: rowId } })).rejects.toThrow('sent is final');
    expect(await statusOf()).toBe('sent');
  });

  it('dead-letters a final attempt whose lease expired', async () => {
    await claimBatch('w1', 10, 60_000);
    await NotificationQueue.update({ retryCount: 3, maxRetries: 3, lockedAt: new Date(Date.now() - 3_600_000) }, { where: { id: rowId } });
    expect(await deadLetterExpiredFinalAttempts(60_000)).toBe(1);
    expect(await statusOf()).toBe('dead_letter');
  });

  it('refuses a change the table does not allow before the statement runs', async () => {
    await claimBatch('w1', 10, 60_000);
    // Plant the mistake: a table in which a row being sent may not become sent.
    jest.replaceProperty(LIFECYCLES, 'NotificationQueue', defineMachine<NotificationQueue['status']>('a queued notification', {
      pending: ['processing', 'cancelled'],
      processing: ['failed', 'dead_letter'],
      sent: [],
      failed: ['processing', 'pending', 'cancelled'],
      cancelled: [],
      dead_letter: ['pending'],
    }));
    const refusal = markSent(rowId, 'w1', {});
    await expect(refusal).rejects.toMatchObject({ name: 'IllegalTransitionError', statusCode: 409, from: 'processing', to: 'sent' });
    await expect(refusal).rejects.toThrow('Cannot move a queued notification from processing to sent. From processing it can go to: failed, dead_letter.');
    expect(await statusOf()).toBe('processing');
  });
});
