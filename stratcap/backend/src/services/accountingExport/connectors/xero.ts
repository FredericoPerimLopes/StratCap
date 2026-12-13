import { Decimal } from 'decimal.js';
import { Cell, formatDate, num } from '../csv';
import { AccountingFileConnector, ExportEntry } from '../types';

/**
 * Xero manual journal import (Accounting > Manual journals > Import). Template columns (asterisk
 * = required): *Narration, *Date, Description, *AccountCode, *TaxRate, *Amount, TrackingName1,
 * TrackingOption1, TrackingName2, TrackingOption2. Debits are positive, credits negative; rows
 * with the same Narration and Date form one journal. Manual journals post in the organisation's
 * base currency only, so foreign-currency entries are exported at their functional amounts.
 */
export const xeroConnector: AccountingFileConnector = {
  target: 'xero',
  label: 'Xero (manual journal CSV import)',
  columns: ['*Narration', '*Date', 'Description', '*AccountCode', '*TaxRate', '*Amount', 'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2'],
  defaultDateFormat: 'DD/MM/YYYY',
  currencyMode: 'functional',
  requiredMappingFields: ['externalAccountCode'],
  notes: [
    'Amounts are in the fund base (functional) currency; foreign entries note the original currency and rate in Description.',
    'TaxRate comes from the account mapping or the run default (e.g. "Tax Exempt", "BAS Excluded", "No VAT").',
    'Xero imports at most 300 lines per manual journal.',
  ],
  buildRows(entries: ExportEntry[], options) {
    const fmt = options.dateFormat || this.defaultDateFormat;
    const defaultTax = options.defaultTaxRate || 'Tax Exempt';
    const rows: Cell[][] = [];
    for (const e of entries) {
      const foreign = e.currency !== e.functionalCurrency;
      const narration = `${e.entryNumber} ${e.description}`.slice(0, 4000);
      for (const l of e.lines) {
        const signed = new Decimal(l.functionalDebit).minus(l.functionalCredit);
        if (signed.isZero()) continue;
        const original = foreign ? ` (${e.currency} ${new Decimal(l.debit).minus(l.credit).toFixed(2)} @ ${e.exchangeRate})` : '';
        rows.push([
          narration,
          formatDate(e.date, fmt),
          `${l.description}${original}`.slice(0, 4000),
          l.externalAccountCode,
          l.taxCode || defaultTax,
          num(signed.toFixed(2)),
          '', '', '', '',
        ]);
      }
    }
    return rows;
  },
};
