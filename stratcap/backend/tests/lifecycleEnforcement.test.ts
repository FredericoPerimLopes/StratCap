import { GeneralLedgerService } from '../src/services/GeneralLedgerService';
import { JournalEntry } from '../src/models/JournalEntry';
import { User, sequelize } from '../src/models';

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
