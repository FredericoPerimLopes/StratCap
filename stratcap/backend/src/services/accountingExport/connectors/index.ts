import type { AccountingTarget } from '../../../models/ExternalAccountMapping';
import type { AccountingFileConnector } from '../types';
import { quickbooksOnlineConnector } from './quickbooksOnline';
import { xeroConnector } from './xero';
import { netsuiteConnector } from './netsuite';

/** File connectors only. Direct API push (OAuth to each vendor) is not implemented. */
export const CONNECTORS: Record<AccountingTarget, AccountingFileConnector> = {
  quickbooks_online: quickbooksOnlineConnector,
  xero: xeroConnector,
  netsuite: netsuiteConnector,
};

export function getConnector(target: string): AccountingFileConnector | null {
  return (CONNECTORS as Record<string, AccountingFileConnector>)[target] ?? null;
}
