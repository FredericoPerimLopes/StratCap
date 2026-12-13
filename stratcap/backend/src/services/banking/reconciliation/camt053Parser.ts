import { XMLParser } from 'fast-xml-parser';
import { Decimal } from 'decimal.js';
import { ParsedStatement, ParsedStatementLine, ReconciliationError, assertIsoDate, clip, last4 } from './types';

/**
 * ISO 20022 camt.053 (BankToCustomerStatement) reader, any 001.xx version (namespaces stripped).
 * Booked entries only; a batch-booked entry whose transaction details carry their own amounts is
 * split into one line per transaction so each LP payment can be matched on its own.
 */

const ARRAY_TAGS = new Set(['Stmt', 'Bal', 'Ntry', 'NtryDtls', 'TxDtls', 'Ustrd', 'Strd']);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  trimValues: true,
  isArray: (name) => ARRAY_TAGS.has(name),
});

type Node = Record<string, any> | undefined;

const text = (v: any): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') return v['#text'] !== undefined ? String(v['#text']) : null;
  return String(v);
};

const arr = <T = any>(v: T | T[] | undefined): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function dateOf(node: Node, label: string): string | null {
  if (!node) return null;
  const raw = text(node.Dt) ?? text(node.DtTm);
  if (!raw) return null;
  return assertIsoDate(raw.slice(0, 10), label);
}

function amountOf(node: any, label: string): { value: Decimal; currency: string | null } {
  const raw = text(node);
  if (!raw || !/^\d+(\.\d+)?$/.test(raw.trim())) throw new ReconciliationError(`${label}: invalid amount "${raw}"`);
  const currency = node && typeof node === 'object' ? node['@_Ccy'] ?? null : null;
  return { value: new Decimal(raw.trim()), currency: currency ? String(currency).toUpperCase() : null };
}

const partyName = (p: Node): string | null => (p ? text(p.Nm) ?? text(p.Pty?.Nm) : null);
const accountId = (a: Node): string | null => (a ? text(a.Id?.IBAN) ?? text(a.Id?.Othr?.Id) : null);

function remittance(tx: Node, entry: Node): string | null {
  const parts: string[] = [];
  for (const u of arr(tx?.RmtInf?.Ustrd)) {
    const s = text(u);
    if (s) parts.push(s);
  }
  for (const s of arr<any>(tx?.RmtInf?.Strd)) {
    const ref = text(s?.CdtrRefInf?.Ref);
    if (ref) parts.push(ref);
    const addl = arr(s?.AddtlRmtInf).map(text).filter(Boolean);
    parts.push(...(addl as string[]));
  }
  const addtl = text(tx?.AddtlTxInf) ?? text(entry?.AddtlNtryInf);
  if (addtl) parts.push(addtl);
  return clip(parts.join(' | '), 1000);
}

function balanceOf(bals: any[], codes: string[]): Decimal | null {
  for (const code of codes) {
    const bal = bals.find((b) => (text(b?.Tp?.CdOrPrtry?.Cd) ?? text(b?.Tp?.CdOrPrtry?.Prtry)) === code);
    if (bal) {
      const { value } = amountOf(bal.Amt, `balance ${code}`);
      return text(bal.CdtDbtInd) === 'DBIT' ? value.negated() : value;
    }
  }
  return null;
}

export function parseCamt053(xml: string): ParsedStatement[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new ReconciliationError('camt.053 files with DOCTYPE or ENTITY declarations are refused');
  let doc: any;
  try {
    doc = parser.parse(xml);
  } catch (error) {
    throw new ReconciliationError(`Not well-formed XML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const root = doc?.Document?.BkToCstmrStmt;
  if (!root) throw new ReconciliationError('Not a camt.053 document (Document/BkToCstmrStmt missing)');
  const statements = arr<any>(root.Stmt);
  if (!statements.length) throw new ReconciliationError('camt.053 document has no statements');

  return statements.map((stmt, sIdx) => {
    const stmtId = clip(text(stmt.Id), 140) || `stmt-${sIdx + 1}`;
    const acctCcy = text(stmt.Acct?.Ccy)?.toUpperCase() ?? null;
    const bals = arr<any>(stmt.Bal);
    const opening = balanceOf(bals, ['OPBD', 'PRCD']);
    const closing = balanceOf(bals, ['CLBD']);
    const balCcy = bals.map((b) => (b?.Amt && typeof b.Amt === 'object' ? b.Amt['@_Ccy'] : null)).find(Boolean);
    const currency = (acctCcy || balCcy || '').toUpperCase();
    const lines: ParsedStatementLine[] = [];

    arr<any>(stmt.Ntry).forEach((entry, eIdx) => {
      const label = `statement ${stmtId} entry ${eIdx + 1}`;
      const status = text(entry.Sts?.Cd) ?? text(entry.Sts);
      if (status && status !== 'BOOK') return;
      const entryAmt = amountOf(entry.Amt, label);
      const entryDir = text(entry.CdtDbtInd) === 'DBIT' ? 'debit' : 'credit';
      const bookingDate = dateOf(entry.BookgDt, label) ?? dateOf(entry.ValDt, label);
      if (!bookingDate) throw new ReconciliationError(`${label}: no booking or value date`);
      const valueDate = dateOf(entry.ValDt, label);
      const isReversal = text(entry.RvslInd) === 'true';
      const entryRef = clip(text(entry.AcctSvcrRef) ?? text(entry.NtryRef), 140);
      const txs = arr<any>(entry.NtryDtls).flatMap((d) => arr<any>(d?.TxDtls));

      const txAmounts = txs.map((tx) => {
        const node = tx?.AmtDtls?.TxAmt?.Amt ?? tx?.Amt;
        return node !== undefined ? amountOf(node, label).value : null;
      });
      const canSplit = txs.length > 1 && txAmounts.every((a) => a !== null)
        && txAmounts.reduce((s, a) => s.plus(a!), new Decimal(0)).equals(entryAmt.value);
      const units = canSplit ? txs.map((tx, i) => ({ tx, amount: txAmounts[i]! })) : [{ tx: txs[0], amount: entryAmt.value }];

      units.forEach(({ tx, amount }, uIdx) => {
        const txDir = tx && text(tx.CdtDbtInd) ? (text(tx.CdtDbtInd) === 'DBIT' ? 'debit' : 'credit') : entryDir;
        const parties = tx?.RltdPties;
        const counterparty = txDir === 'credit' ? parties?.Dbtr : parties?.Cdtr;
        const counterpartyAcct = txDir === 'credit' ? parties?.DbtrAcct : parties?.CdtrAcct;
        const e2e = text(tx?.Refs?.EndToEndId);
        lines.push({
          bookingDate,
          valueDate,
          amount: amount.toDecimalPlaces(2).toFixed(2),
          direction: txDir,
          currency: (entryAmt.currency || currency).toUpperCase(),
          endToEndId: e2e && e2e !== 'NOTPROVIDED' ? clip(e2e, 35) : null,
          bankReference: clip(text(tx?.Refs?.AcctSvcrRef) ?? entryRef, 140),
          reference: clip(text(tx?.Refs?.InstrId) ?? text(tx?.Refs?.PmtInfId) ?? text(entry.NtryRef), 140),
          remittanceInfo: remittance(tx, entry),
          counterpartyName: clip(partyName(counterparty), 140),
          counterpartyAccountLast4: last4(accountId(counterpartyAcct)),
          isReversal,
          rawData: {
            statementId: stmtId,
            entry: eIdx + 1,
            tx: uIdx + 1,
            bankTxCode: text(entry.BkTxCd?.Domn?.Cd),
            // ACH trace numbers travel in ClrSysRef / Prtry refs; returns carry RtrInf/Rsn.
            clearingRef: clip(text(tx?.Refs?.ClrSysRef) ?? text(tx?.Refs?.Prtry?.Ref), 140),
            returnReasonCode: clip(text(tx?.RtrInf?.Rsn?.Cd) ?? text(tx?.RtrInf?.Rsn?.Prtry), 10),
          },
        });
      });
    });

    const dates = lines.map((l) => l.bookingDate).sort();
    const frDt = text(stmt.FrToDt?.FrDtTm)?.slice(0, 10) ?? null;
    const toDt = text(stmt.FrToDt?.ToDtTm)?.slice(0, 10) ?? null;
    return {
      statementIdentifier: stmtId,
      accountIdentifier: accountId(stmt.Acct),
      currency: currency || lines[0]?.currency || 'USD',
      fromDate: frDt ? assertIsoDate(frDt, 'FrDtTm') : dates[0] ?? null,
      toDate: toDt ? assertIsoDate(toDt, 'ToDtTm') : dates[dates.length - 1] ?? null,
      openingBalance: opening ? opening.toFixed(2) : null,
      closingBalance: closing ? closing.toFixed(2) : null,
      lines,
    };
  });
}
