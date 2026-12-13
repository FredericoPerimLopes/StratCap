import { Decimal } from 'decimal.js';
import { isValidBic, sepaIdentifier, sepaText } from './validators';

/**
 * ISO 20022 pain.001.001.03 customer credit transfer initiation.
 *
 * One PmtInf per rail: SEPA (SvcLvl SEPA, ChrgBr SLEV, IBAN only), cross-border SWIFT (BIC
 * creditor agent, ChrgBr SHAR) and US domestic wire (creditor agent by USABA clearing member id).
 * Free text is reduced to the SEPA restricted Latin character set and XML-escaped; element order
 * follows the XSD sequence. Control sums are computed with Decimal and printed with 2 decimals.
 */

export const PAIN001_NAMESPACE = 'urn:iso:std:iso:20022:tech:xsd:pain.001.001.03';

export type Pain001Rail = 'sepa' | 'swift' | 'wire';

export interface Pain001Debtor {
  name: string;
  iban?: string | null;
  accountNumber?: string | null;
  bic?: string | null;
  routingNumber?: string | null;
  country?: string | null;
  currency: string;
}

export interface Pain001Transaction {
  instrId: string;
  endToEndId: string;
  amount: string;
  currency: string;
  rail: Pain001Rail;
  creditorName: string;
  creditorCountry?: string | null;
  iban?: string | null;
  accountNumber?: string | null;
  bic?: string | null;
  routingNumber?: string | null;
  intermediaryBic?: string | null;
  remittanceInfo?: string | null;
}

export interface Pain001BuildInput {
  messageId: string;
  createdAt: Date;
  initiatingPartyName: string;
  requestedExecutionDate: string;
  debtor: Pain001Debtor;
  transactions: Pain001Transaction[];
}

export interface Pain001PaymentInfoSummary {
  paymentInfoId: string;
  rail: Pain001Rail;
  numberOfTransactions: number;
  controlSum: string;
}

export interface Pain001BuildResult {
  xml: string;
  messageId: string;
  numberOfTransactions: number;
  controlSum: string;
  paymentInfos: Pain001PaymentInfoSummary[];
}

export class Pain001FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Pain001FormatError';
  }
}

export const escapeXml = (value: unknown): string =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const isoDateTime = (d: Date): string => d.toISOString().slice(0, 19);

class XmlWriter {
  private out: string[] = [];
  private depth = 0;

  open(tag: string, attrs = ''): this {
    this.out.push(`${'  '.repeat(this.depth)}<${tag}${attrs}>`);
    this.depth += 1;
    return this;
  }

  close(tag: string): this {
    this.depth -= 1;
    this.out.push(`${'  '.repeat(this.depth)}</${tag}>`);
    return this;
  }

  leaf(tag: string, value: string, attrs = ''): this {
    this.out.push(`${'  '.repeat(this.depth)}<${tag}${attrs}>${escapeXml(value)}</${tag}>`);
    return this;
  }

  toString(): string {
    return this.out.join('\n');
  }
}

const RAIL_ORDER: Pain001Rail[] = ['sepa', 'swift', 'wire'];

function amountString(amount: string): string {
  const d = new Decimal(amount);
  if (d.lte(0)) throw new Pain001FormatError(`Amount ${amount} must be positive`);
  if (d.decimalPlaces() > 2) throw new Pain001FormatError(`Amount ${amount} has fractions of a cent`);
  if (d.gt('999999999999.99')) throw new Pain001FormatError(`Amount ${amount} is too large`);
  return d.toFixed(2);
}

function writeFinInstn(w: XmlWriter, opts: { bic?: string | null; routingNumber?: string | null; notProvided?: boolean }): void {
  w.open('FinInstnId');
  if (opts.bic) w.leaf('BIC', opts.bic.toUpperCase());
  else if (opts.routingNumber) {
    w.open('ClrSysMmbId').open('ClrSysId').leaf('Cd', 'USABA').close('ClrSysId').leaf('MmbId', opts.routingNumber).close('ClrSysMmbId');
  } else if (opts.notProvided) {
    w.open('Othr').leaf('Id', 'NOTPROVIDED').close('Othr');
  }
  w.close('FinInstnId');
}

function writeAccount(w: XmlWriter, tag: string, iban?: string | null, accountNumber?: string | null, currency?: string): void {
  w.open(tag).open('Id');
  if (iban) w.leaf('IBAN', iban);
  else if (accountNumber) w.open('Othr').leaf('Id', sepaIdentifier(accountNumber, 34)).close('Othr');
  else throw new Pain001FormatError(`${tag} needs an IBAN or account number`);
  w.close('Id');
  if (currency) w.leaf('Ccy', currency);
  w.close(tag);
}

function validateTransaction(tx: Pain001Transaction, batchCurrency: string): void {
  const where = `Transaction ${tx.endToEndId}`;
  if (!tx.endToEndId || tx.endToEndId.length > 35 || sepaIdentifier(tx.endToEndId) !== tx.endToEndId) {
    throw new Pain001FormatError(`${where}: EndToEndId must be 1-35 characters of the SEPA set`);
  }
  if (tx.currency !== batchCurrency) throw new Pain001FormatError(`${where}: currency ${tx.currency} differs from ${batchCurrency}`);
  if (tx.rail === 'sepa') {
    if (tx.currency !== 'EUR') throw new Pain001FormatError(`${where}: SEPA transfers must be EUR`);
    if (!tx.iban) throw new Pain001FormatError(`${where}: SEPA transfers need the creditor IBAN`);
  }
  if (tx.rail === 'swift' && !(tx.bic && isValidBic(tx.bic))) throw new Pain001FormatError(`${where}: cross-border transfers need a valid creditor BIC`);
  if (tx.rail === 'wire' && !tx.routingNumber && !tx.bic) throw new Pain001FormatError(`${where}: domestic wires need the creditor ABA routing number`);
  if (!tx.iban && !tx.accountNumber) throw new Pain001FormatError(`${where}: creditor account is missing`);
}

export function buildPain001(input: Pain001BuildInput): Pain001BuildResult {
  const messageId = sepaIdentifier(input.messageId, 35);
  if (!messageId || messageId.length > 30) throw new Pain001FormatError('messageId must be 1-30 characters (PmtInfId adds a suffix)');
  if (!input.transactions.length) throw new Pain001FormatError('A pain.001 message needs at least one transaction');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.requestedExecutionDate)) throw new Pain001FormatError('requestedExecutionDate must be YYYY-MM-DD');
  const currency = input.debtor.currency;
  input.transactions.forEach((tx) => validateTransaction(tx, currency));
  const seenIds = new Set<string>();
  for (const tx of input.transactions) {
    if (seenIds.has(tx.endToEndId)) throw new Pain001FormatError(`Duplicate EndToEndId ${tx.endToEndId}`);
    seenIds.add(tx.endToEndId);
  }

  const groups = RAIL_ORDER
    .map((rail) => ({ rail, txs: input.transactions.filter((t) => t.rail === rail) }))
    .filter((g) => g.txs.length > 0);
  const total = input.transactions.reduce((sum, t) => sum.plus(amountString(t.amount)), new Decimal(0));
  const controlSum = total.toFixed(2);

  const w = new XmlWriter();
  w.open('Document', ` xmlns="${PAIN001_NAMESPACE}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`);
  w.open('CstmrCdtTrfInitn');
  w.open('GrpHdr')
    .leaf('MsgId', messageId)
    .leaf('CreDtTm', isoDateTime(input.createdAt))
    .leaf('NbOfTxs', String(input.transactions.length))
    .leaf('CtrlSum', controlSum)
    .open('InitgPty').leaf('Nm', sepaText(input.initiatingPartyName, 70)).close('InitgPty')
    .close('GrpHdr');

  const paymentInfos: Pain001PaymentInfoSummary[] = [];
  groups.forEach((group, index) => {
    const paymentInfoId = `${messageId}-${index + 1}`;
    const groupSum = group.txs.reduce((sum, t) => sum.plus(amountString(t.amount)), new Decimal(0)).toFixed(2);
    paymentInfos.push({ paymentInfoId, rail: group.rail, numberOfTransactions: group.txs.length, controlSum: groupSum });
    w.open('PmtInf')
      .leaf('PmtInfId', paymentInfoId)
      .leaf('PmtMtd', 'TRF')
      .leaf('BtchBookg', 'true')
      .leaf('NbOfTxs', String(group.txs.length))
      .leaf('CtrlSum', groupSum);
    if (group.rail === 'sepa') {
      w.open('PmtTpInf').open('SvcLvl').leaf('Cd', 'SEPA').close('SvcLvl').close('PmtTpInf');
    } else if (group.rail === 'wire') {
      w.open('PmtTpInf').open('SvcLvl').leaf('Cd', 'URGP').close('SvcLvl').close('PmtTpInf');
    }
    w.leaf('ReqdExctnDt', input.requestedExecutionDate);
    w.open('Dbtr').leaf('Nm', sepaText(input.debtor.name, 70));
    if (input.debtor.country) w.open('PstlAdr').leaf('Ctry', input.debtor.country.toUpperCase()).close('PstlAdr');
    w.close('Dbtr');
    writeAccount(w, 'DbtrAcct', input.debtor.iban, input.debtor.accountNumber, currency);
    w.open('DbtrAgt');
    writeFinInstn(w, { bic: input.debtor.bic, routingNumber: input.debtor.routingNumber, notProvided: true });
    w.close('DbtrAgt');
    w.leaf('ChrgBr', group.rail === 'sepa' ? 'SLEV' : 'SHAR');

    for (const tx of group.txs) {
      w.open('CdtTrfTxInf');
      w.open('PmtId').leaf('InstrId', sepaIdentifier(tx.instrId, 35)).leaf('EndToEndId', tx.endToEndId).close('PmtId');
      w.open('Amt').leaf('InstdAmt', amountString(tx.amount), ` Ccy="${escapeXml(tx.currency)}"`).close('Amt');
      if (tx.intermediaryBic && group.rail !== 'sepa') {
        w.open('IntrmyAgt1');
        writeFinInstn(w, { bic: tx.intermediaryBic });
        w.close('IntrmyAgt1');
      }
      if (group.rail === 'sepa') {
        if (tx.bic) {
          w.open('CdtrAgt');
          writeFinInstn(w, { bic: tx.bic });
          w.close('CdtrAgt');
        }
      } else if (group.rail === 'swift') {
        w.open('CdtrAgt');
        writeFinInstn(w, { bic: tx.bic });
        w.close('CdtrAgt');
      } else {
        w.open('CdtrAgt');
        writeFinInstn(w, { routingNumber: tx.routingNumber, bic: tx.routingNumber ? null : tx.bic });
        w.close('CdtrAgt');
      }
      w.open('Cdtr').leaf('Nm', sepaText(tx.creditorName, 70));
      if (tx.creditorCountry) w.open('PstlAdr').leaf('Ctry', tx.creditorCountry.toUpperCase()).close('PstlAdr');
      w.close('Cdtr');
      writeAccount(w, 'CdtrAcct', tx.iban, tx.accountNumber);
      const remittance = sepaText(tx.remittanceInfo ?? '', 140);
      if (remittance) w.open('RmtInf').leaf('Ustrd', remittance).close('RmtInf');
      w.close('CdtTrfTxInf');
    }
    w.close('PmtInf');
  });

  w.close('CstmrCdtTrfInitn');
  w.close('Document');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${w.toString()}\n`;
  return { xml, messageId, numberOfTransactions: input.transactions.length, controlSum, paymentInfos };
}
