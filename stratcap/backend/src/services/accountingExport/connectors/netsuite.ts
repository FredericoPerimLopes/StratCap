import { Decimal } from 'decimal.js';
import { Cell, formatDate, num } from '../csv';
import { AccountingFileConnector, ExportEntry } from '../types';

const isZero = (v: string) => new Decimal(v).isZero();

/**
 * NetSuite Import Assistant, Transactions > Journal Entry. Header fields (External ID, Date,
 * Subsidiary for OneWorld, Currency, Exchange Rate, Memo) repeat on every line; line fields are
 * Account, Debit, Credit, Memo, Name. Rows sharing an External ID form one entry. Field mapping
 * is done in the assistant, so header names here only need to be unambiguous.
 */
export const netsuiteConnector: AccountingFileConnector = {
  target: 'netsuite',
  label: 'NetSuite (journal entry CSV import)',
  columns: ['External ID', 'Date', 'Subsidiary', 'Currency', 'Exchange Rate', 'Memo', 'Account', 'Debit', 'Credit', 'Line Memo', 'Name'],
  defaultDateFormat: 'MM/DD/YYYY',
  currencyMode: 'native',
  requiredMappingFields: ['codeOrName'],
  notes: [
    'Account is the account number when mapped (set "Use Account Numbers"), otherwise the account name.',
    'Currency holds the ISO code; NetSuite matches it against the currency record name, so name the currency records by ISO code or adjust in the field mapping.',
    'Subsidiary is required for OneWorld accounts: pass it as a run option.',
    'External ID is stable per StratCap entry, so re-importing the same entry is refused by NetSuite instead of booked twice.',
  ],
  buildRows(entries: ExportEntry[], options) {
    const fmt = options.dateFormat || this.defaultDateFormat;
    const rows: Cell[][] = [];
    for (const e of entries) {
      for (const l of e.lines) {
        rows.push([
          `stratcap-je-${e.journalEntryId}`,
          formatDate(e.date, fmt),
          options.subsidiary || '',
          e.currency,
          num(e.exchangeRate),
          `${e.entryNumber}: ${e.description}`.slice(0, 999),
          l.externalAccountCode || l.externalAccountName,
          isZero(l.debit) ? '' : num(l.debit),
          isZero(l.credit) ? '' : num(l.credit),
          l.description.slice(0, 4000),
          '',
        ]);
      }
    }
    return rows;
  },
};
