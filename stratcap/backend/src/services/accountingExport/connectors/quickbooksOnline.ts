import { Decimal } from 'decimal.js';
import { Cell, formatDate, num } from '../csv';
import { AccountingFileConnector, ExportEntry } from '../types';

const isZero = (v: string) => new Decimal(v).isZero();

/**
 * QuickBooks Online journal entry import (Settings > Import data > Journal entries). Intuit's help
 * article lists Journal No., Journal Date, Account Name, Journal/Description, Debits, Credits and
 * Name; headers are mapped in the import wizard. Lines with the same Journal No. form one entry.
 * Currency Code / Exchange Rate apply only to companies with multicurrency on.
 */
export const quickbooksOnlineConnector: AccountingFileConnector = {
  target: 'quickbooks_online',
  label: 'QuickBooks Online (journal entry CSV import)',
  columns: ['Journal No', 'Journal Date', 'Currency Code', 'Exchange Rate', 'Account Name', 'Debits', 'Credits', 'Description', 'Name'],
  defaultDateFormat: 'MM/DD/YYYY',
  currencyMode: 'native',
  requiredMappingFields: ['externalAccountName'],
  notes: [
    'Account Name must be the QuickBooks account name; sub-accounts as "Parent:Sub".',
    'Turn off "Warn if duplicate journal number is used" or Journal No. values may be rejected.',
    'Currency Code and Exchange Rate are filled only for entries not in the fund base currency.',
  ],
  buildRows(entries: ExportEntry[], options) {
    const fmt = options.dateFormat || this.defaultDateFormat;
    const rows: Cell[][] = [];
    for (const e of entries) {
      const foreign = e.currency !== e.functionalCurrency;
      for (const l of e.lines) {
        rows.push([
          e.docNumber,
          formatDate(e.date, fmt),
          foreign ? e.currency : '',
          foreign ? num(e.exchangeRate) : '',
          l.externalAccountName,
          isZero(l.debit) ? '' : num(l.debit),
          isZero(l.credit) ? '' : num(l.credit),
          `${e.entryNumber}: ${l.description}`.slice(0, 4000),
          '',
        ]);
      }
    }
    return rows;
  },
};
