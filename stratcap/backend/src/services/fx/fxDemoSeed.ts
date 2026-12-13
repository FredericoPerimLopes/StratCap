import { JournalEntry } from '../../models/JournalEntry';
import User from '../../models/User';
import { GeneralLedgerService } from '../GeneralLedgerService';

/**
 * Idempotent demo data for FX revaluation: a USD fund holding EUR cash (asset) and owing a GBP
 * management fee (liability), booked at historical rates before the 2025-12-31 demo closing rates
 * (EUR/USD 1.09, GBP/USD 1.27). Revaluing at 2025-12-31 gives a 10,000.00 gain and a 4,000.00 loss.
 */
const DEMO_ENTRIES = [
  {
    reference: 'DEMO-FX-EUR-CASH',
    entryDate: '2025-12-15',
    currency: 'EUR',
    exchangeRate: '1.08',
    amount: '1000000.00',
    debit: 'CASH',
    credit: 'PARTNERS_CAPITAL_CONTRIBUTIONS',
    description: 'Demo: EUR capital contribution received into EUR cash account',
  },
  {
    reference: 'DEMO-FX-GBP-FEE',
    entryDate: '2025-12-15',
    currency: 'GBP',
    exchangeRate: '1.25',
    amount: '200000.00',
    debit: 'MANAGEMENT_FEE_EXPENSE',
    credit: 'MANAGEMENT_FEE_PAYABLE',
    description: 'Demo: GBP management fee accrued to UK adviser',
  },
] as const;

export async function seedFxDemoBalances(fundId: number, functionalCurrency = 'USD'): Promise<boolean[]> {
  const gl = new GeneralLedgerService();
  const accounts = await gl.ensureDefaultAccounts(fundId);
  const user = (await User.findOne({ where: { email: 'verify@example.com' } })) || (await User.findOne({ order: [['id', 'ASC']] }));
  if (!user) return [];

  const created: boolean[] = [];
  for (const demo of DEMO_ENTRIES) {
    const existing = await JournalEntry.findOne({ where: { reference: demo.reference, fundId } });
    if (existing) {
      created.push(false);
      continue;
    }
    const entry = await gl.createJournalEntry({
      entryDate: new Date(`${demo.entryDate}T12:00:00Z`),
      description: demo.description,
      reference: demo.reference,
      sourceType: 'manual',
      fundId,
      currency: demo.currency,
      functionalCurrency,
      exchangeRate: demo.exchangeRate,
      lineItems: [
        { glAccountId: accounts[demo.debit].id, debitAmount: demo.amount, creditAmount: '0', fundId },
        { glAccountId: accounts[demo.credit].id, debitAmount: '0', creditAmount: demo.amount, fundId },
      ],
    }, user.id);
    await gl.postJournalEntry(entry.id, user.id);
    created.push(true);
  }
  return created;
}
