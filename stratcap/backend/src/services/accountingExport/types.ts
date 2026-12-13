import type { AccountingTarget } from '../../models/ExternalAccountMapping';
import type { Cell } from './csv';

export class AccountingExportError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly details?: unknown) {
    super(message);
    this.name = 'AccountingExportError';
  }
}

export interface ExportLine {
  lineNumber: number;
  glAccountId: number;
  glAccountNumber: string;
  glAccountName: string;
  externalAccountCode: string | null;
  externalAccountName: string | null;
  taxCode: string | null;
  /** Transaction-currency amounts, 2dp, one side zero. */
  debit: string;
  credit: string;
  /** Functional (fund base) currency amounts, 2dp, balanced on their own. */
  functionalDebit: string;
  functionalCredit: string;
  description: string;
}

export interface ExportEntry {
  journalEntryId: number;
  entryNumber: string;
  /** Short, stable document number (<= 21 chars, the QuickBooks DocNumber limit). */
  docNumber: string;
  date: string; // YYYY-MM-DD
  description: string;
  reference: string | null;
  currency: string;
  functionalCurrency: string;
  exchangeRate: string;
  status: 'posted' | 'reversed';
  reversalOfEntryNumber: string | null;
  lines: ExportLine[];
}

export interface ConnectorOptions {
  dateFormat?: string;
  /** NetSuite OneWorld subsidiary name. */
  subsidiary?: string;
  /** Xero tax rate used when the account mapping has none. */
  defaultTaxRate?: string;
}

export interface AccountingFileConnector {
  target: AccountingTarget;
  label: string;
  columns: string[];
  defaultDateFormat: string;
  /** native: the file carries the transaction currency and rate; functional: amounts converted to the fund's base currency. */
  currencyMode: 'native' | 'functional';
  /** What an account mapping must provide for this target. */
  requiredMappingFields: Array<'externalAccountCode' | 'externalAccountName' | 'codeOrName'>;
  notes: string[];
  buildRows(entries: ExportEntry[], options: ConnectorOptions): Cell[][];
}
