jest.mock('../src/services/banking/wireChangeNotifications', () => ({
  notifyWireChange: jest.fn(async () => 1),
}));

import os from 'os';
import path from 'path';
import { XMLParser } from 'fast-xml-parser';
import {
  abaCheckDigit,
  checkIban,
  isValidAbaRouting,
  isValidBic,
  isValidIban,
  nachaText,
  sepaText,
} from '../src/services/banking/validators';
import { decryptJson, encryptJson, isInCoolingOff, maskedAccountView, validateBankDetails } from '../src/services/banking/bankDetails';
import { buildNachaFile, NachaEntryInput, NachaOriginator, toCents } from '../src/services/banking/nacha';
import { buildPain001, Pain001Transaction } from '../src/services/banking/pain001';
import { AccountCandidate, classifyPayables, Payable } from '../src/services/banking/classification';
import { generatePaymentFile, InstructionSnapshot, sha256 } from '../src/services/banking/paymentFile';
import {
  assertApproversIndependent,
  assertCanRecordCallback,
  lpInvestorScope,
  resolveCallbackContact,
} from '../src/services/banking/wireChangeRules';
import { executeWireChange } from '../src/services/banking/wireChangeService';
import { executeRelease } from '../src/services/banking/paymentBatchService';
import { batchStatusFor, markInstructionReturned, markInstructionSettled } from '../src/services/banking/paymentSettlement';
import sequelize from '../src/db/database';
import * as distributionPayments from '../src/services/distributionPayments';
import * as cashRecorder from '../src/services/CashTransactionRecorder';
import { capitalActivityPayables } from '../src/services/banking/payables';
import { createWireChangeRequest } from '../src/services/banking/wireChangeService';
import { GeneralLedgerService } from '../src/services/GeneralLedgerService';
import { JournalEntry } from '../src/models/JournalEntry';
import CapitalActivity from '../src/models/CapitalActivity';
import Commitment from '../src/models/Commitment';
import DistributionAllocation from '../src/models/DistributionAllocation';
import CashTransaction from '../src/models/Transaction';
import User from '../src/models/User';
import { notifyWireChange } from '../src/services/banking/wireChangeNotifications';
import { ApprovalService } from '../src/services/governance/approvalService';
import type { ApprovalStore, NewRequestRecord, PolicyRecord, RequestRecord } from '../src/services/governance/types';
import { sanitizeAuditPayload } from '../src/middleware/auditMiddleware';
import WireChangeRequest from '../src/models/WireChangeRequest';
import InvestorBankAccount from '../src/models/InvestorBankAccount';
import InvestorEntity from '../src/models/InvestorEntity';
import PaymentBatch from '../src/models/PaymentBatch';
import PaymentInstruction from '../src/models/PaymentInstruction';
import FundBankProfile from '../src/models/FundBankProfile';
import { LocalStorageDriver, resetStorageForTests } from '../src/services/storage';
import { secretsManager } from '../src/config/secrets';

beforeAll(async () => {
  process.env.FIELD_ENCRYPTION_KEY = process.env.FIELD_ENCRYPTION_KEY || 'ab'.repeat(32);
  process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'unit-test-password';
  await secretsManager.initialize();
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.WIRE_CHANGE_COOLING_OFF_HOURS;
});

describe('validators', () => {
  it('accepts valid ABA routing numbers and rejects bad check digits / prefixes', () => {
    for (const ok of ['021000021', '011000015', '121000358', '026009593']) expect(isValidAbaRouting(ok)).toBe(true);
    for (const bad of ['021000022', '000000000', '02100002', '0210000211', 'ABCDEFGHI', '991000021', '']) expect(isValidAbaRouting(bad)).toBe(false);
    expect(abaCheckDigit('02100002')).toBe(1);
  });

  it('validates IBAN mod-97, country length and normalises spacing', () => {
    for (const ok of ['DE89370400440532013000', 'GB82WEST12345698765432', 'FR1420041010050500013M02606', 'NL91ABNA0417164300', 'de89 3704 0044 0532 0130 00']) {
      expect(isValidIban(ok)).toBe(true);
    }
    expect(checkIban('DE89370400440532013001')).toEqual({ valid: false, reason: 'IBAN check digits are wrong' });
    expect(checkIban('DE8937040044053201300')).toMatchObject({ valid: false, reason: expect.stringMatching(/22 characters/) });
    expect(checkIban('XX89370400440532013000')).toMatchObject({ valid: false, reason: expect.stringMatching(/not supported/) });
    expect(isValidIban('DE89-3704')).toBe(false);
  });

  it('validates BIC format, country and rejects test BICs', () => {
    for (const ok of ['DEUTDEFF', 'DEUTDEFF500', 'NWBKGB2L', 'BOFAUS3N', 'bnpafrpp']) expect(isValidBic(ok)).toBe(true);
    for (const bad of ['DEUTXXFF', 'DEU1DEFF', 'DEUTDE', 'DEUTDEF0', 'DEUTDEFF50', 'DEUTDEFF5000']) expect(isValidBic(bad)).toBe(false);
  });

  it('sanitises names for NACHA and the SEPA character set', () => {
    expect(nachaText('Société Générale & Fils; <b>')).toBe('SOCIETE GENERALE & FILS B');
    expect(sepaText('Müller & Søn <Ltd> "quoted" #1', 70)).toBe("Muller + Son Ltd quoted 1");
    expect(sepaText('x'.repeat(100), 70)).toHaveLength(70);
  });

  it('validates bank details per rail', () => {
    const ach = validateBankDetails({ currency: 'USD', paymentRail: 'ach', accountHolderName: 'Jane Doe', bankName: 'Chase', bankCountry: 'US', routingNumber: '021000021', accountNumber: '123456789', accountType: 'checking' });
    expect(ach.sensitive).toEqual({ accountNumber: '123456789', routingNumber: '021000021', iban: null });
    expect(() => validateBankDetails({ currency: 'EUR', paymentRail: 'ach', accountHolderName: 'Jane', bankName: 'Chase', bankCountry: 'US', routingNumber: '021000022', accountNumber: '1' }))
      .toThrow(/ACH accounts must be USD.*not a valid ABA.*accountNumber.*accountType/);
    expect(() => validateBankDetails({ currency: 'EUR', paymentRail: 'sepa', accountHolderName: 'Acme', bankName: 'X Bank', bankCountry: 'TR', iban: 'TR330006100519786457841326' }))
      .toThrow(/not in the SEPA zone/);
    const swift = validateBankDetails({ currency: 'GBP', paymentRail: 'swift', accountHolderName: 'Acme Ltd', bankName: 'NatWest', bankCountry: 'GB', iban: 'GB82 WEST 1234 5698 7654 32', swiftBic: 'nwbkgb2l' });
    expect(swift.sensitive.iban).toBe('GB82WEST12345698765432');
    expect(swift.swiftBic).toBe('NWBKGB2L');
  });

  it('keeps bank details encrypted at rest and masked on the way out', () => {
    const stored = encryptJson({ accountNumber: '123456789', routingNumber: '021000021', iban: null });
    expect(stored.startsWith('enc:')).toBe(true);
    expect(stored).not.toContain('123456789');
    expect(decryptJson<any>(stored).accountNumber).toBe('123456789');
    const view = maskedAccountView({ id: 1, investorEntityId: 2, currency: 'USD', accountHolderName: 'J', bankName: 'B', bankCountry: 'US', paymentRail: 'ach', accountLast4: '6789', routingLast4: '0021', status: 'active', activatedAt: new Date(), detailsEncrypted: stored } as any);
    expect(JSON.stringify(view)).not.toMatch(/123456789|enc:/);
    expect(view.accountNumberMasked).toBe('****6789');
    expect(view.inCoolingOff).toBe(true);
    expect(sanitizeAuditPayload({ accountNumber: '123', routingNumber: '1', iban: 'x', swiftBic: 'y', odfiAccountNumber: 'z', companyIdentification: 'w' }))
      .toEqual({ accountNumber: '[REDACTED]', routingNumber: '[REDACTED]', iban: '[REDACTED]', swiftBic: '[REDACTED]', odfiAccountNumber: '[REDACTED]', companyIdentification: '[REDACTED]' });
  });
});

const originator: NachaOriginator = {
  odfiRoutingNumber: '121000358',
  odfiBankName: 'Bank of America',
  immediateOrigin: '123456789',
  immediateOriginName: 'StratCap Fund I LP',
  companyName: 'STRATCAP FUND I',
  companyIdentification: '1234567890',
  companyEntryDescription: 'DISTRIB',
};
const entries: NachaEntryInput[] = [
  { ref: 11, secCode: 'PPD', receiverName: 'José Álvarez-Fernández de la Peña', receiverId: 'INV1', routingNumber: '021000021', accountNumber: '000123456789', accountType: 'checking', amount: '0.10' },
  { ref: 12, secCode: 'PPD', receiverName: 'Jane Doe', receiverId: 'INV2', routingNumber: '011000015', accountNumber: '987654321', accountType: 'savings', amount: '0.20' },
  { ref: 13, secCode: 'CCD', receiverName: 'Acme Pension Trust', receiverId: 'INV3', routingNumber: '121000358', accountNumber: '55-55-55', accountType: 'checking', amount: '1234567.89' },
];

describe('NACHA file', () => {
  const built = buildNachaFile({ originator, entries, effectiveEntryDate: '2026-12-16', createdAt: new Date('2026-12-15T14:05:00Z'), fileIdModifier: 'B', referenceCode: 'PB7' });
  const { lines } = built;

  it('has 94-character records padded to a whole block with 9-filled records', () => {
    expect(lines.every((l) => l.length === 94)).toBe(true);
    expect(lines.length % 10).toBe(0);
    expect(built.content.endsWith('\n')).toBe(true);
    // 1 header + (5 + 2 entries + 8) + (5 + 1 entry + 8) + 9 = 9 records, plus one 9-filled pad
    expect(lines.length).toBe(10);
    expect(built.blockCount).toBe(1);
  });

  it('writes the file header field by field', () => {
    const h = lines[0];
    expect(h.slice(0, 1)).toBe('1');
    expect(h.slice(1, 3)).toBe('01');
    expect(h.slice(3, 13)).toBe(' 121000358');
    expect(h.slice(13, 23)).toBe(' 123456789');
    expect(h.slice(23, 29)).toBe('261215');
    expect(h.slice(29, 33)).toBe('1405');
    expect(h.slice(33, 34)).toBe('B');
    expect(h.slice(34, 37)).toBe('094');
    expect(h.slice(37, 39)).toBe('10');
    expect(h.slice(39, 40)).toBe('1');
    expect(h.slice(40, 63)).toBe('BANK OF AMERICA'.padEnd(23));
    expect(h.slice(63, 86)).toBe('STRATCAP FUND I LP'.padEnd(23));
    expect(h.slice(86, 94)).toBe('PB7     ');
  });

  it('writes PPD and CCD batches with entries, traces, entry hash and control totals', () => {
    const [ppdHeader, e1, e2, ppdControl, ccdHeader, e3, ccdControl, fileControl, filler1, filler2] = lines.slice(1);
    expect(ppdHeader.slice(0, 4)).toBe('5220');
    expect(ppdHeader.slice(4, 20)).toBe('STRATCAP FUND I ');
    expect(ppdHeader.slice(40, 50)).toBe('1234567890');
    expect(ppdHeader.slice(50, 53)).toBe('PPD');
    expect(ppdHeader.slice(53, 63)).toBe('DISTRIB   ');
    expect(ppdHeader.slice(69, 75)).toBe('261216');
    expect(ppdHeader.slice(78, 79)).toBe('1');
    expect(ppdHeader.slice(79, 87)).toBe('12100035');
    expect(ppdHeader.slice(87, 94)).toBe('0000001');
    expect(ccdHeader.slice(50, 53)).toBe('CCD');
    expect(ccdHeader.slice(87, 94)).toBe('0000002');

    expect(e1.slice(0, 1)).toBe('6');
    expect(e1.slice(1, 3)).toBe('22');
    expect(e1.slice(3, 11)).toBe('02100002');
    expect(e1.slice(11, 12)).toBe('1');
    expect(e1.slice(12, 29)).toBe('000123456789     ');
    expect(e1.slice(29, 39)).toBe('0000000010');
    expect(e1.slice(39, 54)).toBe('INV1           ');
    expect(e1.slice(54, 76)).toBe('JOSE ALVAREZ-FERNANDEZ');
    expect(e1.slice(78, 79)).toBe('0');
    expect(e1.slice(79, 94)).toBe('121000350000001');
    expect(e2.slice(1, 3)).toBe('32');
    expect(e3.slice(12, 29)).toBe('555555           ');
    expect(e3.slice(29, 39)).toBe('0123456789');
    expect(built.traceNumbers).toEqual({ 11: '121000350000001', 12: '121000350000002', 13: '121000350000003' });

    expect(ppdControl.slice(0, 4)).toBe('8220');
    expect(ppdControl.slice(4, 10)).toBe('000002');
    expect(ppdControl.slice(10, 20)).toBe(String(2100002 + 1100001).padStart(10, '0'));
    expect(ppdControl.slice(20, 32)).toBe('000000000000');
    expect(ppdControl.slice(32, 44)).toBe('000000000030');
    expect(ppdControl.slice(44, 54)).toBe('1234567890');
    expect(ppdControl.slice(79, 87)).toBe('12100035');
    expect(ccdControl.slice(32, 44)).toBe('000123456789');

    expect(fileControl.slice(0, 1)).toBe('9');
    expect(fileControl.slice(1, 7)).toBe('000002');
    expect(fileControl.slice(7, 13)).toBe('000001');
    expect(fileControl.slice(13, 21)).toBe('00000003');
    expect(fileControl.slice(21, 31)).toBe(String(2100002 + 1100001 + 12100035).padStart(10, '0'));
    expect(fileControl.slice(31, 43)).toBe('000000000000');
    expect(fileControl.slice(43, 55)).toBe('000123456819');
    expect(fileControl.slice(55)).toBe(' '.repeat(39));
    expect(built.totalCreditCents).toBe(123456819n);
    expect(filler1).toBe('9'.repeat(94));
    expect(filler2).toBeUndefined();
  });

  it('pads with 9-records, adds a balancing offset when configured, and refuses bad amounts', () => {
    const offset = buildNachaFile({ originator: { ...originator, offsetAccountNumber: '4444333322' }, entries: entries.slice(0, 1), effectiveEntryDate: '2026-12-16', createdAt: new Date() });
    expect(offset.lines.length).toBe(10);
    expect(offset.lines[1].slice(1, 4)).toBe('200');
    const offsetEntry = offset.lines[3];
    expect(offsetEntry.slice(1, 3)).toBe('27');
    expect(offsetEntry.slice(29, 39)).toBe('0000000010');
    expect(offset.totalDebitCents).toBe(offset.totalCreditCents);
    expect(offset.lines.slice(6).every((l) => l === '9'.repeat(94))).toBe(true);
    expect(offset.lines[5].slice(0, 1)).toBe('9');
    expect(() => toCents('1.005')).toThrow(/fractions of a cent/);
    expect(toCents('0.1') + toCents('0.2')).toBe(30n);
    expect(() => buildNachaFile({ originator, entries: [{ ...entries[0], amount: '100000000.00' }], effectiveEntryDate: '2026-12-16', createdAt: new Date() })).toThrow(/limit/);
  });
});

describe('pain.001.001.03', () => {
  const txs: Pain001Transaction[] = [
    { instrId: 'PI1', endToEndId: 'SCAAA1', amount: '1000.10', currency: 'EUR', rail: 'sepa', creditorName: 'Müller & Söhne <GmbH>', creditorCountry: 'DE', iban: 'DE89370400440532013000', remittanceInfo: 'Distribution DIST-001' },
    { instrId: 'PI2', endToEndId: 'SCAAA2', amount: '2000.20', currency: 'EUR', rail: 'sepa', creditorName: 'Banque Client', iban: 'FR1420041010050500013M02606', bic: 'BNPAFRPP' },
    { instrId: 'PI3', endToEndId: 'SCAAA3', amount: '0.30', currency: 'EUR', rail: 'swift', creditorName: 'Acme Ltd', iban: 'GB82WEST12345698765432', bic: 'NWBKGB2L', intermediaryBic: 'DEUTDEFF' },
  ];
  const built = buildPain001({
    messageId: 'PB261215ABCDEF',
    createdAt: new Date('2026-12-15T10:00:00Z'),
    initiatingPartyName: 'StratCap Fund I',
    requestedExecutionDate: '2026-12-16',
    debtor: { name: 'StratCap Fund I', iban: 'NL91ABNA0417164300', bic: 'ABNANL2A', currency: 'EUR' },
    transactions: txs,
  });
  const doc = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(built.xml).Document;

  it('parses back with matching group header count and control sum', () => {
    expect(built.xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(doc['@_xmlns']).toBe('urn:iso:std:iso:20022:tech:xsd:pain.001.001.03');
    const hdr = doc.CstmrCdtTrfInitn.GrpHdr;
    expect(hdr.MsgId).toBe('PB261215ABCDEF');
    expect(hdr.NbOfTxs).toBe('3');
    expect(hdr.CtrlSum).toBe('3000.60');
    const infos = doc.CstmrCdtTrfInitn.PmtInf;
    expect(infos).toHaveLength(2);
    const amounts: string[] = [];
    for (const info of infos) {
      const list = Array.isArray(info.CdtTrfTxInf) ? info.CdtTrfTxInf : [info.CdtTrfTxInf];
      expect(String(list.length)).toBe(info.NbOfTxs);
      list.forEach((t: any) => amounts.push(t.Amt.InstdAmt['#text']));
    }
    const cents = amounts.reduce((s, a) => s + toCents(a), 0n);
    expect(cents).toBe(300060n);
  });

  it('writes SEPA and cross-border payment information correctly', () => {
    const [sepa, swift] = doc.CstmrCdtTrfInitn.PmtInf;
    expect(sepa.PmtTpInf.SvcLvl.Cd).toBe('SEPA');
    expect(sepa.ChrgBr).toBe('SLEV');
    expect(sepa.CtrlSum).toBe('3000.30');
    expect(sepa.DbtrAcct.Id.IBAN).toBe('NL91ABNA0417164300');
    expect(sepa.DbtrAgt.FinInstnId.BIC).toBe('ABNANL2A');
    const first = sepa.CdtTrfTxInf[0];
    expect(first.PmtId.EndToEndId).toBe('SCAAA1');
    expect(first.Amt.InstdAmt['@_Ccy']).toBe('EUR');
    expect(first.Cdtr.Nm).toBe('Muller + Sohne GmbH');
    expect(first.CdtrAgt).toBeUndefined();
    expect(first.RmtInf.Ustrd).toBe('Distribution DIST-001');
    expect(sepa.CdtTrfTxInf[1].CdtrAgt.FinInstnId.BIC).toBe('BNPAFRPP');
    expect(swift.ChrgBr).toBe('SHAR');
    expect(swift.CdtTrfTxInf.CdtrAgt.FinInstnId.BIC).toBe('NWBKGB2L');
    expect(swift.CdtTrfTxInf.IntrmyAgt1.FinInstnId.BIC).toBe('DEUTDEFF');
    expect(built.xml).not.toMatch(/<GmbH>|&(?!amp;|lt;|gt;|quot;|apos;)/);
  });

  it('refuses invalid transactions', () => {
    const base = { messageId: 'M1', createdAt: new Date(), initiatingPartyName: 'X', requestedExecutionDate: '2026-12-16', debtor: { name: 'X', iban: 'NL91ABNA0417164300', currency: 'EUR' } };
    expect(() => buildPain001({ ...base, transactions: [{ ...txs[0], endToEndId: 'bad id/' }] })).toThrow(/EndToEndId/);
    expect(() => buildPain001({ ...base, transactions: [{ ...txs[2], bic: null }] })).toThrow(/BIC/);
    expect(() => buildPain001({ ...base, transactions: [{ ...txs[0], currency: 'USD' }] })).toThrow(/currency/);
    expect(() => buildPain001({ ...base, transactions: [txs[0], txs[0]] })).toThrow(/Duplicate/);
  });
});

describe('exception classification and cooling-off', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  const payable = (investorEntityId: number, overrides: Partial<Payable> = {}): Payable => ({
    sourceType: 'capital_activity', sourceId: 5, sourceKey: `capital_activity:5:${investorEntityId}`, investorEntityId,
    investorName: `LP ${investorEntityId}`, amount: '100.00', currency: 'USD', remittanceInfo: 'Dist', sourceRefs: {}, ...overrides,
  });
  const account = (id: number, investorEntityId: number, overrides: Partial<AccountCandidate> = {}): AccountCandidate => ({
    id, investorEntityId, currency: 'USD', paymentRail: 'ach', status: 'active', activatedAt: new Date('2026-12-01T00:00:00Z'), ...overrides,
  });
  const run = (hours = 48) => classifyPayables({
    payables: [payable(1), payable(2), payable(3), payable(4), payable(5), payable(6), payable(7), payable(8, { amount: '0' }), payable(9)],
    activeAccounts: [
      account(1, 1),
      account(3, 3, { currency: 'EUR', paymentRail: 'sepa' }),
      account(4, 4, { activatedAt: new Date('2026-12-15T00:00:00Z') }),
      account(5, 5, { paymentRail: 'wire' }),
      account(6, 6),
      account(7, 7),
      account(9, 9),
    ],
    format: 'nacha', currency: 'USD', now, coolingOffHours: hours,
    liveClaims: new Map([['capital_activity:5:6', 41]]),
    pendingWireChanges: new Set(['7:USD']),
  });

  it('turns every unpayable LP into a listed exception, never a silent drop', () => {
    const { included, exceptions } = run();
    expect(included.map((i) => i.payable.investorEntityId)).toEqual([1, 9]);
    const reasons = Object.fromEntries(exceptions.map((e) => [e.investorEntityId, e.reason]));
    expect(reasons).toEqual({ 2: 'no_active_account', 3: 'currency_mismatch', 4: 'cooling_off', 5: 'rail_not_supported', 6: 'already_in_batch', 7: 'wire_change_pending', 8: 'non_positive_amount' });
    expect(exceptions.find((e) => e.investorEntityId === 4)!.coolingOffUntil).toBe('2026-12-17T00:00:00.000Z');
    expect(exceptions.find((e) => e.investorEntityId === 6)!.existingBatchId).toBe(41);
    expect(included.length + exceptions.length).toBe(9);
  });

  it('includes the account once cooling-off is over (or configured to 0)', () => {
    expect(run(0).included.map((i) => i.payable.investorEntityId)).toEqual([1, 4, 9]);
    process.env.WIRE_CHANGE_COOLING_OFF_HOURS = '0';
    expect(isInCoolingOff(new Date())).toBe(false);
    process.env.WIRE_CHANGE_COOLING_OFF_HOURS = '48';
    expect(isInCoolingOff(new Date(Date.now() - 47 * 3_600_000))).toBe(true);
    expect(isInCoolingOff(new Date(Date.now() - 49 * 3_600_000))).toBe(false);
  });
});

describe('wire-change workflow rules', () => {
  const contacts = [
    { id: 'investor:email', kind: 'email' as const, label: 'LP', value: 'lp@example.com', source: 'investor record' },
    { id: 'investor:phone', kind: 'phone' as const, label: 'LP', value: '+1 212 555 0100', source: 'investor record' },
  ];
  const request = { id: 9, status: 'pending_callback' as const, requestedBy: 50, callbackVerifiedBy: null, contactsOnFile: contacts };

  it('requires a GP user other than the requester to record the callback', () => {
    expect(() => assertCanRecordCallback(request, { id: 50, role: 'manager' })).toThrow(/submitted the change/);
    expect(() => assertCanRecordCallback(request, { id: 60, role: 'viewer' })).toThrow(/GP staff/);
    expect(() => assertCanRecordCallback({ ...request, status: 'pending_approval' }, { id: 60, role: 'analyst' })).toThrow(/awaits callback/);
    expect(() => assertCanRecordCallback(request, { id: 60, role: 'analyst' })).not.toThrow();
  });

  it('only accepts a phone number that was on file before the request', () => {
    expect(resolveCallbackContact(request, 'investor:phone').value).toBe('+1 212 555 0100');
    expect(() => resolveCallbackContact(request, 'investor:email')).toThrow(/phone numbers on file/);
    expect(() => resolveCallbackContact(request, '+1 555 999 0000')).toThrow(/phone numbers on file/);
  });

  it('keeps requester, callback recorder and approver three different people', () => {
    const verified = { ...request, status: 'pending_approval' as const, callbackVerifiedBy: 60 };
    expect(() => assertApproversIndependent(verified, [50])).toThrow(/requester/);
    expect(() => assertApproversIndependent(verified, [60])).toThrow(/recorded the callback/);
    expect(() => assertApproversIndependent(verified, [])).toThrow(/independent approver/);
    expect(() => assertApproversIndependent(verified, [70])).not.toThrow();
  });

  it('scopes LP users to their own investor entity', () => {
    expect(lpInvestorScope({ id: 1, role: 'viewer', investorEntityId: 7 })).toBe(7);
    expect(lpInvestorScope({ id: 1, role: 'viewer', investorEntityId: 7 }, '7')).toBe(7);
    expect(() => lpInvestorScope({ id: 1, role: 'viewer', investorEntityId: 7 }, 8)).toThrow(/your own/);
    expect(() => lpInvestorScope({ id: 1, role: 'viewer', investorEntityId: null })).toThrow(/not linked/);
    expect(() => lpInvestorScope({ id: 1, role: 'manager', investorEntityId: 7 })).toThrow();
  });
});

/** Minimal in-memory approval store (same contract as the Sequelize one). */
class MemStore implements ApprovalStore {
  requests = new Map<number, RequestRecord>();
  private nextId = 1;
  constructor(private policy: PolicyRecord) {}
  async transaction<T>(fn: (tx: unknown) => Promise<T>) { return fn({}); }
  async savepoint<T>(tx: unknown, fn: (sp: unknown) => Promise<T>) { return fn(tx); }
  async getPolicy() { return this.policy; }
  async findOpenRequest() { return null; }
  async createRequest(data: NewRequestRecord) {
    const r = { ...structuredClone(data), id: this.nextId++ } as RequestRecord;
    this.requests.set(r.id, r);
    return structuredClone(r);
  }
  async lockRequest(id: number) { const r = this.requests.get(id); return r ? structuredClone(r) : null; }
  async saveRequest(record: RequestRecord) { this.requests.set(record.id, structuredClone(record)); }
  async audit() { /* not needed */ }
}

describe('wire-change approval executor', () => {
  const policy: PolicyRecord = { actionType: 'wire_instruction_change', enabled: true, mandatory: true, thresholdAmount: null, approverRoles: ['admin', 'manager'], requiredApprovals: 1, expiryHours: 48 };

  function fakeRequest(overrides: Record<string, unknown> = {}) {
    return {
      id: 9, investorEntityId: 7, currency: 'USD', newBankAccountId: 101, requestedBy: 50, callbackVerifiedBy: 60, status: 'pending_approval', approvalRequestId: 1,
      contactsOnFile: [{ id: 'investor:email', kind: 'email', label: 'LP', value: 'lp@example.com', source: 'x' }],
      callbackAttempts: [{ outcome: 'confirmed', calledAt: '2026-12-15T10:00:00Z', contactName: 'Jane', phoneMasked: '***-***-0100' }],
      update: jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; }),
      ...overrides,
    };
  }

  function setup(requestOverrides: Record<string, unknown> = {}) {
    const service = new ApprovalService(new MemStore(policy));
    service.registerExecutor('wire_instruction_change', executeWireChange);
    const request = fakeRequest(requestOverrides);
    const oldAccount = { id: 100, status: 'active', update: jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; }) };
    const newAccount = { id: 101, status: 'pending_verification', bankName: 'New Bank', accountLast4: '4321', update: jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; }) };
    jest.spyOn(WireChangeRequest, 'findByPk').mockResolvedValue(request as any);
    jest.spyOn(InvestorBankAccount, 'findByPk').mockResolvedValue(newAccount as any);
    jest.spyOn(InvestorBankAccount, 'findAll').mockResolvedValue([oldAccount] as any);
    jest.spyOn(InvestorEntity, 'findByPk').mockResolvedValue({ id: 7, name: 'LP Seven' } as any);
    return { service, request, oldAccount, newAccount };
  }

  const submit = (service: ApprovalService, makerId: number) => service.createPendingRequest({
    actionType: 'wire_instruction_change', entityType: 'wire_change_request', entityId: 9, amount: null,
    summary: 'change', payload: { wireChangeRequestId: 9, investorEntityId: 7, newBankAccountId: 101 }, maker: { id: makerId, role: 'manager' },
  });

  it('the callback recorder (maker) cannot approve', async () => {
    const { service } = setup();
    const pending = await submit(service, 60);
    await expect(service.approve(pending.id, { id: 60, role: 'manager' })).rejects.toThrow(/cannot approve or reject their own/);
  });

  it('the requester cannot approve: the executor refuses and nothing changes', async () => {
    const { service, oldAccount, newAccount } = setup();
    const pending = await submit(service, 60);
    const outcome = await service.approve(pending.id, { id: 50, role: 'admin' });
    expect(outcome.executed).toBe(false);
    expect(outcome.request.status).toBe('failed');
    expect(outcome.request.executionError).toMatch(/requester of a wire change cannot approve/);
    expect(oldAccount.update).not.toHaveBeenCalled();
    expect(newAccount.update).not.toHaveBeenCalled();
  });

  it('an independent approver activates the new account, supersedes the old one and notifies prior contacts', async () => {
    process.env.WIRE_CHANGE_COOLING_OFF_HOURS = '48';
    const { service, request, oldAccount, newAccount } = setup();
    const pending = await submit(service, 60);
    const outcome = await service.approve(pending.id, { id: 70, role: 'manager' });
    expect(outcome.executed).toBe(true);
    expect(oldAccount.status).toBe('superseded');
    expect((oldAccount as any).supersededById).toBe(101);
    expect(newAccount.status).toBe('active');
    expect((newAccount as any).verification).toMatchObject({ requestedBy: 50, callbackRecordedBy: 60, approverIds: [70] });
    expect(request.status).toBe('activated');
    expect(isInCoolingOff((newAccount as any).activatedAt)).toBe(true);
    expect(notifyWireChange).toHaveBeenCalledWith('activated', expect.objectContaining({ contacts: request.contactsOnFile }), expect.anything());
  });

  it('cannot be approved before a successful callback', async () => {
    const { service } = setup({ status: 'pending_callback', callbackVerifiedBy: null });
    const pending = await submit(service, 60);
    const outcome = await service.approve(pending.id, { id: 70, role: 'manager' });
    expect(outcome.request.status).toBe('failed');
    expect(outcome.request.executionError).toMatch(/not awaiting approval/);
  });

  it('refuses to run without an approver when the policy is switched off', async () => {
    setup();
    await expect(executeWireChange(
      { id: null, actionType: 'wire_instruction_change', entityType: 'wire_change_request', entityId: '9', payload: { wireChangeRequestId: 9 }, makerId: 60 },
      { transaction: undefined, actor: { id: 60, role: 'manager' }, makerId: 60, approverIds: [], approvalRequestId: null },
    )).rejects.toThrow(/approval/);
  });
});

describe('payment release: snapshot, file, hash', () => {
  const profileSecrets = { odfiRoutingNumber: '121000358', immediateOrigin: '123456789', companyIdentification: '1234567890', odfiAccountNumber: '4444333322' };
  const profile: Record<string, unknown> = {
    fundId: 3, companyName: 'STRATCAP FUND I', originatorName: 'StratCap Fund I LP', odfiBankName: 'Bank of America', companyEntryDescription: 'DISTRIB',
    nachaOffsetEntry: false,
  };
  const updater = () => jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; });
  const makeBatch = () => ({ id: 7, fundId: 3, reference: 'PB261215TEST', format: 'nacha', currency: 'USD', totalAmount: '350.25', requestedExecutionDate: '2026-12-16', status: 'pending_approval', approvalRequestId: 5, createdBy: 10, metadata: {}, update: updater() });
  const makeInstructions = () => [
    { id: 1, investorEntityId: 21, bankAccountId: 201, amount: '100.00', currency: 'USD', endToEndId: 'SCA1', remittanceInfo: 'D1', metadata: { investorType: 'individual' }, update: updater() },
    { id: 2, investorEntityId: 22, bankAccountId: 202, amount: '250.25', currency: 'USD', endToEndId: 'SCA2', remittanceInfo: 'D1', metadata: { investorType: 'institution' }, update: updater() },
  ];
  const account = (id: number, investorEntityId: number, accountNumber: string, status = 'active') => ({
    id, investorEntityId, status, accountHolderName: `Holder ${id}`, bankName: 'Bank', bankCountry: 'US', paymentRail: 'ach', accountType: 'checking',
    activatedAt: new Date('2026-11-01T00:00:00Z'), detailsEncrypted: encryptJson({ accountNumber, routingNumber: '021000021', iban: null }),
  });
  const payload = (instructions: any[]) => ({
    paymentBatchId: 7, totalAmount: '350.25',
    instructions: instructions.map((i) => ({ id: i.id, bankAccountId: i.bankAccountId, amount: i.amount })),
  });
  const ctx = (approverIds = [11]) => ({ transaction: undefined, actor: { id: approverIds[0] ?? 0, role: 'manager' }, makerId: 12, approverIds, approvalRequestId: 5 });

  function mocks(accounts: any[]) {
    const batch = makeBatch();
    const instructions = makeInstructions();
    jest.spyOn(PaymentBatch, 'findByPk').mockResolvedValue(batch as any);
    jest.spyOn(PaymentInstruction, 'findAll').mockResolvedValue(instructions as any);
    jest.spyOn(InvestorBankAccount, 'findAll').mockResolvedValue(accounts as any);
    jest.spyOn(WireChangeRequest, 'findAll').mockResolvedValue([] as any);
    jest.spyOn(FundBankProfile, 'findOne').mockResolvedValue(profile as any);
    return { batch, instructions };
  }

  beforeEach(() => {
    profile.secretsEncrypted = encryptJson(profileSecrets);
    resetStorageForTests(new LocalStorageDriver({ root: path.join(os.tmpdir(), `p6banking-${process.pid}`) }));
  });
  afterAll(() => resetStorageForTests());

  it('snapshots the account details, generates the NACHA file, stores it and records its SHA-256', async () => {
    const { batch, instructions } = mocks([account(201, 21, '11112222'), account(202, 22, '33334444')]);
    const result = await executeRelease({ id: 5, actionType: 'payment_batch_release', entityType: 'payment_batch', entityId: '7', payload: payload(instructions), makerId: 12 }, ctx());
    expect(batch.status).toBe('released');
    expect((batch as any).releasedBy).toBe(11);
    expect((batch as any).fileSha256).toBe(result.fileSha256);
    const { getStorageFor } = await import('../src/services/storage');
    const bytes = await getStorageFor('local').getBuffer((batch as any).fileStorageKey);
    expect(sha256(bytes)).toBe((batch as any).fileSha256);
    const text = bytes.toString('ascii');
    expect(text).toContain('11112222');
    expect(text.split('\n')[0].length).toBe(94);
    expect(result.totalAmount).toBe('350.25');
    const snap = decryptJson<InstructionSnapshot>((instructions[0] as any).snapshotEncrypted)!;
    expect(snap).toMatchObject({ bankAccountId: 201, accountNumber: '11112222', routingNumber: '021000021' });
    expect((instructions[0] as any).status).toBe('included');
    expect((instructions[0] as any).traceNumber).toMatch(/^12100035\d{7}$/);
  });

  it('a later wire change cannot alter an approved file: generation uses only the snapshot', () => {
    const snapshot: InstructionSnapshot = { bankAccountId: 201, accountHolderName: 'Holder', bankName: 'B', bankCountry: 'US', paymentRail: 'ach', accountType: 'checking', accountNumber: '11112222', routingNumber: '021000021', iban: null, swiftBic: null, intermediaryBic: null, creditorCountry: null, investorType: 'individual', takenAt: '' };
    const file = generatePaymentFile({ ...makeBatch(), totalAmount: '100.00' } as any, profile as any, profileSecrets, [{ instruction: makeInstructions()[0] as any, snapshot }], new Date('2026-12-15T00:00:00Z'));
    expect(file.content.toString()).toContain('11112222');
    expect(() => generatePaymentFile({ ...makeBatch(), totalAmount: '100.01' } as any, profile as any, profileSecrets, [{ instruction: makeInstructions()[0] as any, snapshot }], new Date())).toThrow(/differs from batch total/);
  });

  it('fails loudly when an account was superseded between draft and approval', async () => {
    const { batch, instructions } = mocks([account(201, 21, '11112222'), account(202, 22, '33334444', 'superseded')]);
    await expect(executeRelease({ id: 5, actionType: 'payment_batch_release', entityType: 'payment_batch', entityId: '7', payload: payload(instructions), makerId: 12 }, ctx()))
      .rejects.toThrow(/bank account 202 is superseded/);
    expect(batch.update).not.toHaveBeenCalled();
  });

  it('refuses release without an approver, by the batch creator, or for changed instructions', async () => {
    const { instructions } = mocks([account(201, 21, '1'), account(202, 22, '2')]);
    const req = { id: 5, actionType: 'payment_batch_release', entityType: 'payment_batch', entityId: '7', payload: payload(instructions), makerId: 12 };
    await expect(executeRelease(req, ctx([]))).rejects.toThrow(/needs an approver/);
    await expect(executeRelease(req, ctx([10]))).rejects.toThrow(/built the batch/);
    await expect(executeRelease({ ...req, payload: { ...req.payload, instructions: [] } }, ctx())).rejects.toThrow(/changed since approval/);
  });
});

const fakeT: any = { LOCK: { UPDATE: 'UPDATE' } };
const useFakeTransaction = () => jest.spyOn(sequelize, 'transaction').mockImplementation((async (fn: any) => fn(fakeT)) as any);
const row = (fields: Record<string, any>): any => ({ ...fields, update: jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; }) });

describe('settlement contract (used by reconciliation)', () => {
  beforeEach(() => { useFakeTransaction(); });

  it('settles sent instructions and rolls the batch forward; returns release the payable', async () => {
    const instruction: any = { id: 1, batchId: 7, status: 'sent', update: jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; }) };
    const batch: any = { id: 7, status: 'sent', update: jest.fn(async function (this: any, v: any) { Object.assign(this, v); return this; }) };
    jest.spyOn(PaymentInstruction, 'findByPk').mockResolvedValue(instruction);
    jest.spyOn(PaymentBatch, 'findByPk').mockResolvedValue(batch);
    jest.spyOn(PaymentInstruction, 'findAll').mockImplementation(async () => [instruction, { status: 'sent' }] as any);
    await markInstructionSettled(1, { settledAt: new Date('2026-12-16T00:00:00Z'), bankReference: 'FED123', statementLineId: 4 });
    expect(instruction.status).toBe('settled');
    expect(instruction.bankReference).toBe('FED123');
    expect(batch.status).toBe('partially_settled');
    await markInstructionReturned(1, { returnedAt: new Date(), reason: 'R03 No account' });
    expect(instruction.status).toBe('returned');
    expect(instruction.claimActive).toBe(false);
    instruction.status = 'cancelled';
    await expect(markInstructionSettled(1, { settledAt: new Date() })).rejects.toThrow(/cancelled/);
  });
});

describe('settlement pays the distribution (and a return undoes it)', () => {
  beforeEach(() => { useFakeTransaction(); });

  it('batch is settled only when every instruction settled; returns give closed_with_returns', () => {
    expect(batchStatusFor('sent', ['settled', 'settled', 'cancelled'])).toBe('settled');
    expect(batchStatusFor('sent', ['settled', 'returned'])).toBe('closed_with_returns');
    expect(batchStatusFor('sent', ['failed'])).toBe('closed_with_returns');
    expect(batchStatusFor('sent', ['settled', 'sent'])).toBe('partially_settled');
    expect(batchStatusFor('released', ['included'])).toBe('released');
  });

  it('settling pays the allocations once at the bank date; a return reverses it and keeps the reason code', async () => {
    const instruction = row({ id: 1, batchId: 7, status: 'sent', endToEndId: 'SC1', sourceType: 'capital_activity', sourceId: 9, sourceRefs: { distributionAllocationIds: [11, 12] }, metadata: { investorName: 'LP' } });
    const batch = row({ id: 7, status: 'sent' });
    jest.spyOn(PaymentInstruction, 'findByPk').mockResolvedValue(instruction);
    jest.spyOn(PaymentBatch, 'findByPk').mockResolvedValue(batch);
    jest.spyOn(PaymentInstruction, 'findAll').mockImplementation(async () => [instruction] as any);
    const record = { capitalActivityId: 9, paymentDate: '2026-12-16T00:00:00.000Z', allocationIds: [11, 12], capitalReturned: {}, unfundedRestored: {}, cashTransactionIds: [77], journalEntryId: 55, totalPaid: '150', completedActivity: true, previousActivityStatus: 'approved' };
    const pay = jest.spyOn(distributionPayments, 'payDistributionAllocations').mockResolvedValue(record);
    const undo = jest.spyOn(distributionPayments, 'reverseDistributionPayment').mockResolvedValue({ reversalJournalEntryId: 56, reversalCashTransactionIds: [78] });
    const settledAt = new Date('2026-12-16T00:00:00Z');

    await markInstructionSettled(1, { settledAt });
    await markInstructionSettled(1, { settledAt }); // confirmed twice: no second payment
    expect(pay).toHaveBeenCalledTimes(1);
    expect(pay).toHaveBeenCalledWith(9, settledAt, { allocationIds: [11, 12], transaction: fakeT });
    expect(instruction.metadata.distributionPayment).toEqual(record);
    expect(batch.status).toBe('settled');

    await markInstructionReturned(1, { returnedAt: new Date('2026-12-18T00:00:00Z'), reason: 'ACH RETURN R03', reasonCode: 'R03' });
    expect(undo).toHaveBeenCalledWith(record, expect.stringContaining('(R03)'), null, fakeT, new Date('2026-12-18T00:00:00Z'));
    expect(instruction).toMatchObject({ status: 'returned', returnReasonCode: 'R03', claimActive: false });
    expect(instruction.metadata.distributionPayment).toMatchObject({ reversalJournalEntryId: 56, reversedAt: expect.any(String) });
    expect(batch.status).toBe('closed_with_returns');
  });

  it('payDistributionAllocations books allocation, commitment, ledger and GL once; reversal restores them', async () => {
    const activity = row({ id: 9, fundId: 1, eventType: 'distribution', status: 'approved', eventNumber: 'D-1', approvedBy: 3, metadata: {} });
    const allocation = row({ id: 11, capitalActivityId: 9, commitmentId: 21, investorEntityId: 31, status: 'approved', totalDistribution: '150.00', returnOfCapital: '100.00' });
    const commitment = row({ id: 21, capitalReturned: '0', commitmentAmount: '1000', unfundedCommitment: '0', metadata: {} });
    jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue(activity);
    const findAll = jest.spyOn(DistributionAllocation, 'findAll').mockResolvedValueOnce([allocation] as any).mockResolvedValueOnce([] as any);
    jest.spyOn(DistributionAllocation, 'count').mockResolvedValue(0 as any);
    jest.spyOn(Commitment, 'findByPk').mockResolvedValue(commitment);
    const cash = jest.spyOn(cashRecorder, 'safeRecordCashTransaction').mockResolvedValue({ id: 77 } as any);
    const post = jest.spyOn(GeneralLedgerService.prototype, 'safePostOperationalEvent').mockResolvedValue({ id: 55 } as any);
    const paidOn = new Date('2026-12-16T00:00:00Z');

    const record = await distributionPayments.payDistributionAllocations(9, paidOn, { allocationIds: [11], transaction: fakeT });
    expect(findAll.mock.calls[0][0]).toMatchObject({ where: { capitalActivityId: 9, status: 'approved', id: [11] } });
    expect(allocation).toMatchObject({ status: 'paid', paymentDate: paidOn });
    expect(commitment.capitalReturned).toBe('100');
    expect(cash.mock.calls[0][0]).toMatchObject({ transactionCode: 'DIST-9-A11', amount: '150.00', transactionDate: paidOn });
    expect(post).toHaveBeenCalledWith(expect.objectContaining({ eventType: 'distribution', amount: '150', entryDate: paidOn }), fakeT);
    expect(activity.status).toBe('completed');
    expect(record).toMatchObject({ allocationIds: [11], journalEntryId: 55, cashTransactionIds: [77], completedActivity: true, previousActivityStatus: 'approved' });

    const again = await distributionPayments.payDistributionAllocations(9, paidOn, { allocationIds: [11], transaction: fakeT });
    expect(again.allocationIds).toEqual([]);
    expect(post).toHaveBeenCalledTimes(1);

    jest.spyOn(DistributionAllocation, 'findByPk').mockResolvedValue(allocation);
    const original = row({ id: 77, fundId: 1, commitmentId: 21, capitalActivityId: 9, transactionType: 'distribution', transactionCode: 'DIST-9-A11', description: 'Distribution D-1 paid', amount: '150.00', currency: 'USD', direction: 'debit', isReversed: false });
    jest.spyOn(CashTransaction, 'findByPk').mockResolvedValue(original);
    const contra = jest.spyOn(CashTransaction, 'create').mockResolvedValue({ id: 78 } as any);
    jest.spyOn(JournalEntry, 'findByPk').mockResolvedValue({ id: 55, postedBy: 3 } as any);
    const reverse = jest.spyOn(GeneralLedgerService.prototype, 'reverseJournalEntry').mockResolvedValue({ id: 56 } as any);
    const reopen = jest.spyOn(CapitalActivity, 'update').mockResolvedValue([1] as any);

    const returnedOn = new Date('2026-12-18T00:00:00Z');
    const undone = await distributionPayments.reverseDistributionPayment(record, 'Returned R03', null, fakeT, returnedOn);
    expect(allocation).toMatchObject({ status: 'approved', paymentDate: null });
    expect(commitment.capitalReturned).toBe('0');
    expect((contra.mock.calls[0][0] as any)).toMatchObject({ reversalOfId: 77, direction: 'credit', amount: '150.00', transactionDate: returnedOn });
    expect(original.isReversed).toBe(true);
    expect(reverse).toHaveBeenCalledWith(55, 'Returned R03', 3, fakeT, { entryDate: returnedOn });
    expect(reopen.mock.calls[0][0]).toMatchObject({ status: 'approved' });
    expect(undone).toEqual({ reversalJournalEntryId: 56, reversalCashTransactionIds: [78] });
  });
});

describe('batch builder: already-paid payables and returned accounts', () => {
  const activity = (status: string): any => ({ id: 5, fundId: 1, eventType: 'distribution', status, currency: 'USD', eventNumber: 'D-5' });
  const allocations: any[] = [
    { id: 1, investorEntityId: 1, status: 'approved', netDistribution: '100.00', taxWithholding: '0' },
    { id: 2, investorEntityId: 2, status: 'paid', paymentDate: new Date('2026-12-10T00:00:00Z'), netDistribution: '50.00', taxWithholding: '0' },
    { id: 3, investorEntityId: 3, status: 'cancelled', netDistribution: '20.00', taxWithholding: '0' },
  ];

  it('treats only approved allocations as payable; paid by hand is an explicit already_paid exception', async () => {
    jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue(activity('approved'));
    jest.spyOn(DistributionAllocation, 'findAll').mockResolvedValue(allocations as any);
    jest.spyOn(InvestorEntity, 'findAll').mockResolvedValue([] as any);
    const { payables } = await capitalActivityPayables(5);
    expect(payables.map((p) => [p.investorEntityId, p.amount, p.blockedReason?.reason ?? null])).toEqual([[1, '100.00', null], [2, '0.00', 'already_paid'], [3, '0.00', 'not_payable']]);
    expect(payables[1].blockedReason!.detail).toMatch(/already paid on 2026-12-10/);
  });

  it('pays nothing on a completed distribution', async () => {
    jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue(activity('completed'));
    jest.spyOn(DistributionAllocation, 'findAll').mockResolvedValue(allocations as any);
    jest.spyOn(InvestorEntity, 'findAll').mockResolvedValue([] as any);
    const { payables } = await capitalActivityPayables(5);
    expect(payables[0].blockedReason?.reason).toBe('already_paid');
    expect(payables.every((p) => p.blockedReason)).toBe(true);
  });

  it('flags an account a previous payment bounced off unless explicitly overridden', () => {
    const base = {
      payables: [{ sourceType: 'capital_activity' as const, sourceId: 5, sourceKey: 'capital_activity:5:1', investorEntityId: 1, investorName: 'LP 1', amount: '100.00', currency: 'USD', remittanceInfo: 'D', sourceRefs: {} }],
      activeAccounts: [{ id: 201, investorEntityId: 1, currency: 'USD', paymentRail: 'ach', status: 'active', activatedAt: new Date('2026-11-01T00:00:00Z') }],
      format: 'nacha' as const, currency: 'USD', now: new Date('2026-12-15T00:00:00Z'), coolingOffHours: 48,
      liveClaims: new Map<string, number>(),
      returnedAccounts: new Map([[201, 'SC123 on 2026-12-12, R03']]),
    };
    const blocked = classifyPayables(base);
    expect(blocked.included).toEqual([]);
    expect(blocked.exceptions[0]).toMatchObject({ reason: 'previous_payment_returned', bankAccountId: 201, detail: expect.stringMatching(/Previous payment to this account was returned \(SC123.*R03\)/) });
    const overridden = classifyPayables({ ...base, allowPreviouslyReturned: true });
    expect(overridden.included).toHaveLength(1);
    expect(overridden.overriddenReturns.map((o) => o.account.id)).toEqual([201]);
  });
});

describe('wire change without a phone on file', () => {
  it('is refused at request time with an actionable message (nothing created)', async () => {
    useFakeTransaction();
    jest.spyOn(InvestorEntity, 'findByPk').mockResolvedValue({ id: 4, name: 'Apex', primaryEmail: 'lp@example.com', primaryPhone: null, metadata: {} } as any);
    jest.spyOn(WireChangeRequest, 'findOne').mockResolvedValue(null);
    jest.spyOn(InvestorBankAccount, 'findOne').mockResolvedValue(null);
    jest.spyOn(User, 'findAll').mockResolvedValue([] as any);
    const create = jest.spyOn(InvestorBankAccount, 'create');
    const details = { currency: 'USD', paymentRail: 'ach', accountHolderName: 'Apex', bankName: 'Chase', bankCountry: 'US', routingNumber: '021000021', accountNumber: '123456789', accountType: 'checking' };
    await expect(createWireChangeRequest({ actor: { id: 2, role: 'manager' } as any, investorEntityId: 4, details, reason: 'New bank' }))
      .rejects.toMatchObject({ statusCode: 422, message: expect.stringMatching(/No phone number on file.*Add a phone number to the investor record/) });
    await expect(createWireChangeRequest({ actor: { id: 9, role: 'viewer' } as any, investorEntityId: 4, details, reason: 'New bank' }))
      .rejects.toThrow(/contact your fund administrator/);
    expect(create).not.toHaveBeenCalled();
  });
});
