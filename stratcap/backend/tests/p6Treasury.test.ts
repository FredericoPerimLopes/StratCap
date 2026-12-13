import { Decimal } from 'decimal.js';
import sequelize from '../src/db/database';
import { parseCsvRows, parseCsvStatement } from '../src/services/banking/reconciliation/csvStatementParser';
import { parseCamt053 } from '../src/services/banking/reconciliation/camt053Parser';
import { checkBalances, fingerprintLines, importStatement } from '../src/services/banking/reconciliation/statementImport';
import {
  AllocationCandidate,
  proposeAllocationMatches,
  proposeInstructionMatches,
} from '../src/services/banking/reconciliation/matchingEngine';
import { applyTargetsToLine, returnReasonCode, unapplyLine } from '../src/services/banking/reconciliation/applyMatches';
import { agingBucket } from '../src/services/banking/reconciliation/summaryService';
import BankStatementMapping from '../src/models/BankStatementMapping';
import BankStatement from '../src/models/BankStatement';
import BankStatementLine from '../src/models/BankStatementLine';
import BankLineApplication from '../src/models/BankLineApplication';
import CapitalAllocation from '../src/models/CapitalAllocation';
import CapitalActivity from '../src/models/CapitalActivity';
import Transaction from '../src/models/Transaction';
import CapitalCallService from '../src/services/CapitalCallService';
import AllocationService from '../src/services/AllocationService';
import { GeneralLedgerService } from '../src/services/GeneralLedgerService';
import { resetStorageForTests } from '../src/services/storage';
import { toCsv, num, neutralizeFormula } from '../src/services/accountingExport/csv';
import { buildExportEntries, describeUnmapped, SourceEntry } from '../src/services/accountingExport/entryBuilder';
import { CONNECTORS } from '../src/services/accountingExport/connectors';
import { runExport } from '../src/services/accountingExport/exportService';
import { JournalEntry } from '../src/models/JournalEntry';
import Fund from '../src/models/Fund';
import ExternalAccountMapping from '../src/models/ExternalAccountMapping';
import { AccountingExportRunEntry } from '../src/models/AccountingExportRun';
import { AccountingExportError } from '../src/services/accountingExport/types';

const fakeStorage = () => {
  const put = jest.fn(async (key: string, body: Buffer) => ({ driver: 'local' as const, key, size: body.length, contentType: 'text/csv' }));
  const driver: any = { name: 'local', put, delete: jest.fn(async () => undefined), getSignedDownloadUrl: jest.fn(), healthCheck: jest.fn() };
  resetStorageForTests(driver);
  return driver;
};
const fakeTx: any = { LOCK: { UPDATE: 'UPDATE' } };
const runInFakeTx = () => jest.spyOn(sequelize, 'transaction').mockImplementation((async (fn: any) => fn(fakeTx)) as any);

describe('P6 treasury: bank reconciliation and accounting export', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    resetStorageForTests();
  });

  describe('CSV statements', () => {
    it('reads quoted fields, a signed amount column and a header mapping', () => {
      const csv = 'Date,Amount,Ref,Details,Payer\r\n2026-12-01,"1,000,000.00",R1,"CC-2026-01, Acme Pension",Acme Pension\r\n2026-12-02,-250.50,R2,Bank fee,\r\n,,,Total,\r\n';
      const s = parseCsvStatement(csv, {
        columns: { bookingDate: 'Date', amount: 'Amount', reference: 'Ref', description: 'Details', counterparty: 'Payer' },
      }, { currency: 'USD', statementIdentifier: 'x' });
      expect(s.lines).toHaveLength(2);
      expect(s.lines[0]).toMatchObject({ bookingDate: '2026-12-01', amount: '1000000.00', direction: 'credit', remittanceInfo: 'CC-2026-01, Acme Pension', counterpartyName: 'Acme Pension' });
      expect(s.lines[1]).toMatchObject({ amount: '250.50', direction: 'debit' });
      expect(s.fromDate).toBe('2026-12-01');
      expect(s.toDate).toBe('2026-12-02');
    });

    it('honours debit_positive sign convention, DD/MM/YYYY dates and decimal commas', () => {
      const csv = 'Buchung;Betrag;Text\n03/12/2026;1.234,56;Gebuehr\n04/12/2026;-500,00;Eingang\n';
      const s = parseCsvStatement(csv, {
        delimiter: ';', dateFormat: 'DD/MM/YYYY', decimalSeparator: ',', amountSign: 'debit_positive',
        columns: { bookingDate: 'Buchung', amount: 'Betrag', description: 'Text' },
      }, { currency: 'EUR', statementIdentifier: 'x' });
      expect(s.lines.map((l) => [l.bookingDate, l.direction, l.amount, l.currency])).toEqual([
        ['2026-12-03', 'debit', '1234.56', 'EUR'],
        ['2026-12-04', 'credit', '500.00', 'EUR'],
      ]);
    });

    it('supports separate debit/credit columns, column indexes without a header and an indicator column', () => {
      const split = parseCsvStatement('12/05/2026,,100.00,USD\n12/06/2026,(40.00),,USD\n', {
        hasHeader: false, dateFormat: 'MM/DD/YYYY', columns: { bookingDate: 0, debit: 1, credit: 2, currency: 3 },
      }, { currency: 'USD', statementIdentifier: 'x' });
      expect(split.lines.map((l) => `${l.direction}:${l.amount}`)).toEqual(['credit:100.00', 'debit:40.00']);

      const ind = parseCsvStatement('d,amt,cd\n20261207,75.00,DBIT\n20261207,80.00,CRDT\n', {
        dateFormat: 'YYYYMMDD', columns: { bookingDate: 'd', amount: 'amt', creditDebitIndicator: 'cd' },
      }, { currency: 'USD', statementIdentifier: 'x' });
      expect(ind.lines.map((l) => `${l.direction}:${l.amount}`)).toEqual(['debit:75.00', 'credit:80.00']);
    });

    it('rejects bad dates, missing columns and unterminated quotes with the row number', () => {
      const mapping = { dateFormat: 'YYYY-MM-DD', columns: { bookingDate: 'Date', amount: 'Amount' } };
      expect(() => parseCsvStatement('Date,Amount\n2026-02-30,1\n', mapping, { currency: 'USD', statementIdentifier: 'x' })).toThrow(/row 2/);
      expect(() => parseCsvStatement('Date,Other\n2026-02-03,1\n', mapping, { currency: 'USD', statementIdentifier: 'x' })).toThrow(/Amount/);
      expect(() => parseCsvRows('a,"b\n')).toThrow(/unterminated/);
    });
  });

  const camt = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><GrpHdr><MsgId>M1</MsgId></GrpHdr>
<Stmt><Id>STMT-1</Id><Acct><Id><IBAN>GB33BUKB20201555555555</IBAN></Id><Ccy>USD</Ccy></Acct>
 <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="USD">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-01</Dt></Dt></Bal>
 <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="USD">1450.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-05</Dt></Dt></Bal>
 <Ntry><Amt Ccy="USD">500.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-12-02</Dt></BookgDt><ValDt><Dt>2026-12-03</Dt></ValDt><AcctSvcrRef>BANKREF-1</AcctSvcrRef>
  <NtryDtls><TxDtls><Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs><RltdPties><Dbtr><Pty><Nm>Acme Pension</Nm></Pty></Dbtr><DbtrAcct><Id><IBAN>DE89370400440532013000</IBAN></Id></DbtrAcct></RltdPties><RmtInf><Ustrd>CC-2026-01 capital call</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
 <Ntry><Amt Ccy="USD">50.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><DtTm>2026-12-04T10:00:00</DtTm></BookgDt>
  <NtryDtls><TxDtls><Refs><EndToEndId>E2E-77</EndToEndId></Refs><RltdPties><Cdtr><Nm>Beta LP</Nm></Cdtr></RltdPties></TxDtls></NtryDtls></Ntry>
 <Ntry><Amt Ccy="USD">9.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts><Cd>PDNG</Cd></Sts><BookgDt><Dt>2026-12-05</Dt></BookgDt></Ntry>
</Stmt>
<Stmt><Id>STMT-2</Id><Acct><Id><IBAN>GB33BUKB20201555555555</IBAN></Id><Ccy>USD</Ccy></Acct>
 <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="USD">1450.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-06</Dt></Dt></Bal>
 <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="USD">1750.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-06</Dt></Dt></Bal>
 <Ntry><Amt Ccy="USD">300.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>2026-12-06</Dt></BookgDt>
  <NtryDtls><TxDtls><Refs><EndToEndId>A</EndToEndId></Refs><Amt Ccy="USD">100.00</Amt><RmtInf><Strd><CdtrRefInf><Ref>RF18</Ref></CdtrRefInf></Strd></RmtInf></TxDtls>
  <TxDtls><Refs><EndToEndId>B</EndToEndId></Refs><Amt Ccy="USD">250.00</Amt></TxDtls></NtryDtls></Ntry>
</Stmt></BkToCstmrStmt></Document>`;

  describe('camt.053 statements', () => {
    it('parses statements, booked entries, indicators, dates, references and balances', () => {
      const [s1, s2] = parseCamt053(camt);
      expect(s1).toMatchObject({ statementIdentifier: 'STMT-1', currency: 'USD', openingBalance: '1000.00', closingBalance: '1450.00', accountIdentifier: 'GB33BUKB20201555555555' });
      expect(s1.lines).toHaveLength(2); // the PDNG entry is not booked
      expect(s1.lines[0]).toMatchObject({
        bookingDate: '2026-12-02', valueDate: '2026-12-03', amount: '500.00', direction: 'credit', endToEndId: null,
        bankReference: 'BANKREF-1', counterpartyName: 'Acme Pension', counterpartyAccountLast4: '3000', remittanceInfo: 'CC-2026-01 capital call',
      });
      expect(s1.lines[1]).toMatchObject({ bookingDate: '2026-12-04', direction: 'debit', amount: '50.00', endToEndId: 'E2E-77', counterpartyName: 'Beta LP' });
      expect(checkBalances(s1)).toEqual({ balanceStatus: 'ok', computedClosingBalance: '1450.00', balanceDifference: '0.00' });
      // Transaction amounts (100 + 250) do not add up to the entry (300): kept as one line.
      expect(s2.lines).toHaveLength(1);
      expect(s2.lines[0].amount).toBe('300.00');
      expect(checkBalances(s2).balanceStatus).toBe('ok');
      expect(checkBalances({ ...s2, closingBalance: '1700.00' })).toMatchObject({ balanceStatus: 'break', balanceDifference: '-50.00' });
    });

    it('splits a batch-booked entry whose transactions add up, and refuses entity declarations', () => {
      const split = parseCamt053(camt.replace('<Amt Ccy="USD">250.00</Amt>', '<Amt Ccy="USD">200.00</Amt>'))[1];
      expect(split.lines.map((l) => [l.amount, l.endToEndId, l.remittanceInfo])).toEqual([['100.00', 'A', 'RF18'], ['200.00', 'B', null]]);
      expect(() => parseCamt053('<!DOCTYPE x [<!ENTITY a "b">]><Document/>')).toThrow(/DOCTYPE/);
      expect(() => parseCamt053('<Document><Other/></Document>')).toThrow(/camt.053/);
    });
  });

  describe('duplicate import protection', () => {
    const csvMapping = { columns: { bookingDate: 'Date', amount: 'Amount', description: 'Details' } };
    const account = { id: 7, fundId: 3, isActive: true, currency: 'USD', name: 'Ops', csvMapping, accountHash: null };

    it('fingerprints identical lines inside one file differently but stably', () => {
      const line = { bookingDate: '2026-12-01', amount: '10.00', direction: 'credit' as const, currency: 'USD', remittanceInfo: 'x' };
      const a = fingerprintLines([line, line]);
      expect(a[0]).not.toBe(a[1]);
      expect(fingerprintLines([line, line])).toEqual(a);
    });

    it('returns the earlier statement and adds nothing when the same file is imported again', async () => {
      jest.spyOn(BankStatementMapping, 'findByPk').mockResolvedValue(account as any);
      jest.spyOn(BankStatement, 'findAll').mockResolvedValue([{ id: 11 }] as any);
      const create = jest.spyOn(BankStatementLine, 'create');
      const storage = fakeStorage();
      const r = await importStatement({ bankAccountId: 7, format: 'csv', buffer: Buffer.from('Date,Amount,Details\n2026-12-01,10.00,x\n'), originalName: 's.csv' });
      expect(r).toMatchObject({ duplicateFile: true, linesCreated: 0 });
      expect(create).not.toHaveBeenCalled();
      expect(storage.put).not.toHaveBeenCalled();
    });

    it('skips lines already imported from an overlapping statement', async () => {
      const csv = 'Date,Amount,Details\n2026-12-01,10.00,old\n2026-12-02,20.00,new\n';
      const prints = fingerprintLines(parseCsvStatement(csv, csvMapping, { currency: 'USD', statementIdentifier: 'x' }).lines);
      jest.spyOn(BankStatementMapping, 'findByPk').mockResolvedValue(account as any);
      jest.spyOn(BankStatement, 'findAll').mockResolvedValue([]);
      jest.spyOn(BankStatementLine, 'findAll').mockResolvedValue([{ lineFingerprint: prints[0] }] as any);
      const stmtCreate = jest.spyOn(BankStatement, 'create').mockImplementation((async (v: any) => ({ id: 12, ...v })) as any);
      const lineCreate = jest.spyOn(BankStatementLine, 'create').mockImplementation((async (v: any) => ({ id: 99, ...v })) as any);
      runInFakeTx();
      fakeStorage();
      const r = await importStatement({ bankAccountId: 7, format: 'csv', buffer: Buffer.from(csv), originalName: 's.csv', openingBalance: '0', closingBalance: '30' });
      expect(r).toMatchObject({ duplicateFile: false, linesCreated: 1, linesSkippedAsDuplicate: 1 });
      expect(lineCreate).toHaveBeenCalledWith(expect.objectContaining({ amount: '20.00', lineFingerprint: prints[1] }), expect.anything());
      expect(stmtCreate).toHaveBeenCalledWith(expect.objectContaining({ balanceStatus: 'ok', duplicateLineCount: 1, lineCount: 1 }), expect.anything());
    });
  });

  describe('matching engine', () => {
    const cand = (over: Partial<AllocationCandidate>): AllocationCandidate => ({
      allocationId: 1, capitalActivityId: 1, eventNumber: 'CC-2026-01', investorEntityId: 1, investorName: 'Acme Pension Fund',
      currency: 'USD', outstanding: '1000.00', eventDate: '2026-12-01', dueDate: '2026-12-15', ...over,
    });
    const credit = (amount: string, text: string, payer = 'Acme Pension') => ({
      amount, direction: 'credit' as const, currency: 'USD', bookingDate: '2026-12-10', remittanceInfo: text, counterpartyName: payer,
    });

    it('auto-confirms only an exact, unique, strongly referenced match', () => {
      const s = proposeAllocationMatches(credit('1000.00', 'CC-2026-01'), [cand({}), cand({ allocationId: 2, investorEntityId: 2, investorName: 'Zeta Trust', outstanding: '500.00' })]);
      expect(s[0]).toMatchObject({ autoConfirmable: true, confidence: 100, targets: [{ targetId: 1, amount: '1000.00' }] });
      expect(s[0].reasons.join(' ')).toMatch(/equals the outstanding.*references capital call.*Payer matches/);
    });

    it('leaves an ambiguous match as a suggestion', () => {
      const two = [cand({}), cand({ allocationId: 2, investorEntityId: 2, investorName: 'Acme Pension Plan' })];
      const s = proposeAllocationMatches(credit('1000.00', 'CC-2026-01'), two);
      expect(s).toHaveLength(2);
      expect(s.some((x) => x.autoConfirmable)).toBe(false);
      const noRef = proposeAllocationMatches(credit('1000.00', 'wire'), [cand({})]);
      expect(noRef[0].autoConfirmable).toBeFalsy();
    });

    it('suggests partial payments but never more than is outstanding', () => {
      const partial = proposeAllocationMatches(credit('400.00', 'CC-2026-01'), [cand({})]);
      expect(partial[0]).toMatchObject({ targets: [{ targetId: 1, amount: '400.00' }] });
      expect(partial[0].autoConfirmable).toBeFalsy();
      expect(partial[0].reasons[0]).toMatch(/Partial payment: 400.00 of 1000.00/);
      expect(proposeAllocationMatches(credit('1000.01', 'CC-2026-01'), [cand({})])).toEqual([]);
      expect(proposeAllocationMatches(credit('400.00', 'unrelated', 'Someone Else'), [cand({})])).toEqual([]);
    });

    it('proposes one line paying several allocations of the same investor', () => {
      const s = proposeAllocationMatches(credit('1500.00', 'calls CC-2026-01 CC-2026-02'), [
        cand({}), cand({ allocationId: 2, capitalActivityId: 2, eventNumber: 'CC-2026-02', outstanding: '500.00' }),
      ]);
      expect(s[0].targets.map((t) => [t.targetId, t.amount])).toEqual([[1, '1000.00'], [2, '500.00']]);
      expect(s[0].autoConfirmable).toBeFalsy();
    });

    it('matches outbound lines to payment instructions by EndToEndId first, then amount and beneficiary', () => {
      const instr = [
        { instructionId: 5, endToEndId: 'E2E-77', amount: '50.00', currency: 'USD', status: 'sent', beneficiaryName: 'Beta LP' },
        { instructionId: 6, endToEndId: 'E2E-78', amount: '50.00', currency: 'USD', status: 'sent', beneficiaryName: 'Gamma Holdings' },
      ];
      const debit = { amount: '50.00', direction: 'debit' as const, currency: 'USD', bookingDate: '2026-12-04', endToEndId: 'E2E-77' };
      const s = proposeInstructionMatches(debit, instr);
      expect(s[0]).toMatchObject({ autoConfirmable: true, confidence: 100, targets: [{ targetId: 5, action: 'settle' }] });
      const noId = proposeInstructionMatches({ ...debit, endToEndId: null, counterpartyName: 'Gamma Holdings' }, instr);
      expect(noId[0].targets[0].targetId).toBe(6);
      expect(noId.some((x) => x.autoConfirmable)).toBe(false);
      const ret = proposeInstructionMatches({ ...debit, direction: 'credit' }, instr);
      expect(ret[0]).toMatchObject({ targets: [{ targetId: 5, action: 'return' }], autoConfirmable: false });
    });

    it('matches ACH payments and ACH returns by the NACHA trace number like an EndToEndId', () => {
      const instr = [
        { instructionId: 5, endToEndId: 'SCAAA', traceNumber: '021000020000001', amount: '75.00', currency: 'USD', status: 'sent', beneficiaryName: 'Beta LP' },
        { instructionId: 6, endToEndId: 'SCBBB', traceNumber: '021000020000002', amount: '75.00', currency: 'USD', status: 'sent', beneficiaryName: 'Gamma Holdings' },
      ];
      // A US bank CSV: no EndToEndId, the trace number sits in the description text.
      const paid = { amount: '75.00', direction: 'debit' as const, currency: 'USD', bookingDate: '2026-12-16', remittanceInfo: 'ACH DEBIT PPD TRACE# 021000020000002 GAMMA' };
      const s = proposeInstructionMatches(paid, instr);
      expect(s[0]).toMatchObject({ autoConfirmable: true, confidence: 100, targets: [{ targetId: 6, action: 'settle' }] });
      expect(s[0].reasons[0]).toMatch(/trace number 021000020000002/);
      const ret = proposeInstructionMatches({ ...paid, direction: 'credit', remittanceInfo: 'ACH RETURN R03 NO ACCOUNT ORIG TRACE 021000020000002' }, instr);
      expect(ret).toHaveLength(1);
      expect(ret[0]).toMatchObject({ confidence: 100, targets: [{ targetId: 6, action: 'return' }] });
      // camt.053: the trace number arrives as ClrSysRef; a longer number containing it is not a hit.
      expect(proposeInstructionMatches({ ...paid, remittanceInfo: null, clearingRef: '021000020000001' }, instr)[0].targets[0].targetId).toBe(5);
      expect(proposeInstructionMatches({ ...paid, remittanceInfo: 'REF 9021000020000002' }, instr).some((x) => x.autoConfirmable)).toBe(false);
    });

    it('reads the bank return reason from camt.053 RtrInf or an ACH code in the text', () => {
      const xml = camt.replace('<EndToEndId>E2E-77</EndToEndId>', '<EndToEndId>E2E-77</EndToEndId><ClrSysRef>021000020000009</ClrSysRef>')
        .replace('<Cdtr><Nm>Beta LP</Nm></Cdtr></RltdPties>', '<Cdtr><Nm>Beta LP</Nm></Cdtr></RltdPties><RtrInf><Rsn><Cd>AC04</Cd></Rsn></RtrInf>');
      const line = parseCamt053(xml)[0].lines[1];
      expect(line.rawData).toMatchObject({ clearingRef: '021000020000009', returnReasonCode: 'AC04' });
      expect(returnReasonCode(line as any)).toBe('AC04');
      expect(returnReasonCode({ rawData: {}, remittanceInfo: 'ACH RETURN R03 ORIG TRACE 1', reference: null } as any)).toBe('R03');
      expect(returnReasonCode({ rawData: {}, remittanceInfo: 'wire returned', reference: null } as any)).toBeNull();
    });

    it('ages receivables by days past due', () => {
      expect(agingBucket('2026-12-15', '2026-12-10').bucket).toBe('not_yet_due');
      expect(agingBucket('2026-11-01', '2026-12-10')).toEqual({ bucket: '31_60', daysPastDue: 39 });
      expect(agingBucket('2026-01-01', '2026-12-10').bucket).toBe('over_90');
    });
  });

  describe('applying and reversing matches', () => {
    const line: any = { id: 40, fundId: 3, amount: '400.00', direction: 'credit', currency: 'USD', bookingDate: '2026-12-10', isReversal: false };
    const allocation = (paid: string | null) => ({ id: 9, fundId: 3, capitalActivityId: 2, allocationAmount: '1000.00', paidAmount: paid, status: 'notified', paidDate: null });

    beforeEach(() => {
      jest.spyOn(CapitalActivity, 'findByPk').mockResolvedValue({ id: 2, eventType: 'capital_call', status: 'approved', currency: 'USD', eventNumber: 'CC-2026-01' } as any);
    });

    it('records a partial payment through the existing capital call payment path with the cumulative amount', async () => {
      jest.spyOn(CapitalAllocation, 'findByPk').mockResolvedValue(allocation('300.00') as any);
      const record = jest.spyOn(CapitalCallService.prototype, 'recordCapitalCallPayment').mockResolvedValue({ received: '400.00', cashTransactionId: 71, journalEntryId: 81 });
      const create = jest.spyOn(BankLineApplication, 'create').mockImplementation((async (v: any) => v) as any);
      await applyTargetsToLine(line, [{ targetType: 'capital_allocation', targetId: 9, amount: '400.00' }], 5, fakeTx);
      expect(record).toHaveBeenCalledWith(9, '700.00', new Date('2026-12-10T00:00:00Z'), 'Bank statement line 40', 5, fakeTx);
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ previousPaidAmount: '300.00', cumulativePaidAfter: '700.00', cashTransactionId: 71, journalEntryId: 81 }), expect.anything());
    });

    it('refuses to over-apply an allocation or to apply amounts that do not add up to the line', async () => {
      jest.spyOn(CapitalAllocation, 'findByPk').mockResolvedValue(allocation('700.00') as any);
      const record = jest.spyOn(CapitalCallService.prototype, 'recordCapitalCallPayment');
      await expect(applyTargetsToLine(line, [{ targetType: 'capital_allocation', targetId: 9, amount: '400.00' }], 5, fakeTx)).rejects.toThrow(/over-apply.*300.00 is outstanding/);
      await expect(applyTargetsToLine(line, [{ targetType: 'capital_allocation', targetId: 9, amount: '300.00' }], 5, fakeTx)).rejects.toThrow(/add up/);
      expect(record).not.toHaveBeenCalled();
    });

    it('unmatch restores the allocation, writes a contra ledger row and reverses the GL entry', async () => {
      const app: any = { targetType: 'capital_allocation', targetId: 9, amount: '400.00', previousPaidAmount: '300.00', cumulativePaidAfter: '700.00', previousPaidDate: null, previousStatus: 'notified', cashTransactionId: 71, journalEntryId: 81, update: jest.fn() };
      jest.spyOn(BankLineApplication, 'findAll').mockResolvedValue([app]);
      jest.spyOn(CapitalAllocation, 'findByPk').mockResolvedValue(allocation('700.00') as any);
      const restore = jest.spyOn(AllocationService.prototype, 'updateCapitalAllocationPayment').mockResolvedValue();
      jest.spyOn(CapitalAllocation, 'update').mockResolvedValue([1] as any);
      const original: any = { id: 71, fundId: 3, commitmentId: 4, transactionType: 'capital_call', transactionCode: 'CC-2-A9-700.00', description: 'x', amount: '400.00', currency: 'USD', direction: 'debit', isReversed: false, update: jest.fn() };
      jest.spyOn(Transaction, 'findByPk').mockResolvedValue(original);
      const contra = jest.spyOn(Transaction, 'create').mockResolvedValue({ id: 72 } as any);
      const reverse = jest.spyOn(GeneralLedgerService.prototype, 'reverseJournalEntry').mockResolvedValue({ id: 82 } as any);
      await unapplyLine(line, 'wrong investor', 5, fakeTx);
      expect(restore).toHaveBeenCalledWith(9, '300.00', expect.any(Date), undefined, fakeTx);
      expect(contra).toHaveBeenCalledWith(expect.objectContaining({ direction: 'credit', amount: '400.00', reversalOfId: 71, transactionCode: 'REV-CC-2-A9-700.00-L40' }), expect.anything());
      expect(original.update).toHaveBeenCalledWith({ isReversed: true }, expect.anything());
      expect(reverse).toHaveBeenCalledWith(81, expect.stringContaining('wrong investor'), 5, fakeTx);
      expect(app.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'reversed', reversalCashTransactionId: 72, reversalJournalEntryId: 82 }), expect.anything());
    });

    it('refuses an unmatch that cannot be reversed cleanly', async () => {
      jest.spyOn(BankLineApplication, 'findAll').mockResolvedValue([
        { targetType: 'capital_allocation', targetId: 9, cumulativePaidAfter: '700.00' },
        { targetType: 'payment_instruction', targetId: 5, action: 'settle' },
      ] as any);
      jest.spyOn(CapitalAllocation, 'findByPk').mockResolvedValue(allocation('900.00') as any);
      const restore = jest.spyOn(AllocationService.prototype, 'updateCapitalAllocationPayment');
      await expect(unapplyLine(line, 'oops', 5, fakeTx)).rejects.toThrow(/later payments.*no reverse transition|now shows 900.00 paid/);
      expect(restore).not.toHaveBeenCalled();
    });
  });

  describe('accounting export', () => {
    const accounts = { 1: ['1000', 'Cash'], 2: ['1200', 'Capital Call Receivable'], 3: ['3000', 'Partners Capital'] } as Record<number, [string, string]>;
    const ln = (n: number, gl: number, d: string, c: string, fd?: string, fc?: string, desc = 'line'): any => ({
      lineNumber: n, glAccountId: gl, glAccountNumber: accounts[gl][0], glAccountName: accounts[gl][1], debitAmount: d, creditAmount: c,
      functionalDebitAmount: fd ?? d, functionalCreditAmount: fc ?? c, description: desc,
    });
    const entries: SourceEntry[] = [
      { id: 101, entryNumber: 'JE202612-1', entryDate: '2026-12-05', description: 'Capital call CC-1', status: 'posted', currency: 'USD', functionalCurrency: 'USD', exchangeRate: '1',
        lines: [ln(1, 1, '600.0000', '0'), ln(2, 1, '400.0000', '0'), ln(3, 2, '0', '1000.0000', undefined, undefined, '=HYPERLINK("x")')] },
      { id: 102, entryNumber: 'JE202612-2', entryDate: '2026-12-06', description: 'EUR receipt', status: 'posted', currency: 'EUR', functionalCurrency: 'USD', exchangeRate: '1.08500000',
        lines: [ln(1, 1, '1000.0000', '0', '1085.0000', '0'), ln(2, 3, '0', '1000.0000', '0', '1085.0000')] },
    ];
    const mapping = (gl: number, code: string | null, name: string | null): any => ({ glAccountId: gl, externalAccountCode: code, externalAccountName: name, taxCode: null });
    const allMapped = new Map([[1, mapping(1, '090', 'Checking')], [2, mapping(2, '120', 'Capital Call Receivable')], [3, mapping(3, '300', 'Partner Capital')]]);
    const parse = (csv: string) => csv.trim().split('\r\n').map((r) => parseCsvRows(r)[0]);

    it('writes QuickBooks Online rows column by column with currency only for foreign entries', () => {
      const { entries: e } = buildExportEntries(entries, allMapped);
      const rows = parse(toCsv(CONNECTORS.quickbooks_online.columns, CONNECTORS.quickbooks_online.buildRows(e, {})));
      expect(rows[0]).toEqual(['Journal No', 'Journal Date', 'Currency Code', 'Exchange Rate', 'Account Name', 'Debits', 'Credits', 'Description', 'Name']);
      expect(rows[1]).toEqual(['SC-JE-101', '12/05/2026', '', '', 'Checking', '600.00', '', 'JE202612-1: line', '']);
      expect(rows[3]).toEqual(['SC-JE-101', '12/05/2026', '', '', 'Capital Call Receivable', '', '1000.00', 'JE202612-1: =HYPERLINK("x")', '']);
      expect(rows[4]).toEqual(['SC-JE-102', '12/06/2026', 'EUR', '1.085', 'Checking', '1000.00', '', 'JE202612-2: line', '']);
      for (const id of ['SC-JE-101', 'SC-JE-102']) {
        const r = rows.filter((x) => x[0] === id);
        expect(r.reduce((s, x) => s.plus(x[5] || 0), new Decimal(0)).equals(r.reduce((s, x) => s.plus(x[6] || 0), new Decimal(0)))).toBe(true);
      }
    });

    it('writes Xero rows with signed base-currency amounts and the original currency noted', () => {
      const { entries: e } = buildExportEntries(entries, allMapped);
      const rows = parse(toCsv(CONNECTORS.xero.columns, CONNECTORS.xero.buildRows(e, { defaultTaxRate: 'No VAT' })));
      expect(rows[0]).toEqual(['*Narration', '*Date', 'Description', '*AccountCode', '*TaxRate', '*Amount', 'TrackingName1', 'TrackingOption1', 'TrackingName2', 'TrackingOption2']);
      expect(rows[1]).toEqual(['JE202612-1 Capital call CC-1', '05/12/2026', 'line', '090', 'No VAT', '600.00', '', '', '', '']);
      expect(rows[3][2]).toBe("'=HYPERLINK(\"x\")");
      expect(rows[3][5]).toBe('-1000.00');
      expect(rows[4]).toEqual(['JE202612-2 EUR receipt', '06/12/2026', 'line (EUR 1000.00 @ 1.085)', '090', 'No VAT', '1085.00', '', '', '', '']);
      expect(rows[5][5]).toBe('-1085.00');
      for (const n of ['JE202612-1 Capital call CC-1', 'JE202612-2 EUR receipt']) {
        expect(rows.filter((x) => x[0] === n).reduce((s, x) => s.plus(x[5]), new Decimal(0)).isZero()).toBe(true);
      }
    });

    it('writes NetSuite rows with external id, subsidiary, currency and rate on every line', () => {
      const { entries: e } = buildExportEntries(entries, allMapped);
      const rows = parse(toCsv(CONNECTORS.netsuite.columns, CONNECTORS.netsuite.buildRows(e, { subsidiary: 'Fund I LP' })));
      expect(rows[0]).toEqual(['External ID', 'Date', 'Subsidiary', 'Currency', 'Exchange Rate', 'Memo', 'Account', 'Debit', 'Credit', 'Line Memo', 'Name']);
      expect(rows[1]).toEqual(['stratcap-je-101', '12/05/2026', 'Fund I LP', 'USD', '1', 'JE202612-1: Capital call CC-1', '090', '600.00', '', 'line', '']);
      expect(rows[5]).toEqual(['stratcap-je-102', '12/06/2026', 'Fund I LP', 'EUR', '1.085', 'JE202612-2: EUR receipt', '300', '', '1000.00', 'line', '']);
    });

    it('rounds 4-decimal GL lines to cents and keeps each entry balanced', () => {
      const thirds: SourceEntry = { id: 103, entryNumber: 'JE-3', entryDate: '2026-12-07', description: 'split', status: 'posted', currency: 'USD', functionalCurrency: 'USD', exchangeRate: '1',
        lines: [ln(1, 1, '33.3350', '0'), ln(2, 1, '33.3350', '0'), ln(3, 1, '33.3300', '0'), ln(4, 2, '0', '100.0000')] };
      const { entries: [e], warnings } = buildExportEntries([thirds], allMapped);
      const d = e.lines.reduce((s, l) => s.plus(l.debit), new Decimal(0));
      expect(d.toFixed(2)).toBe('100.00');
      expect(warnings[0]).toMatch(/rounding/);
    });

    it('escapes CSV fields and neutralizes spreadsheet formulas in text only', () => {
      expect(neutralizeFormula('=1+2')).toBe("'=1+2");
      expect(neutralizeFormula('@SUM(A1)')).toBe("'@SUM(A1)");
      expect(neutralizeFormula('-cmd')).toBe("'-cmd");
      expect(toCsv(['a', 'b', 'c'], [['x, "y"', '+1', num('-5.00')]])).toBe('a,b,c\r\n"x, ""y""",\'+1,-5.00\r\n');
    });

    it('lists unmapped accounts and refuses the export instead of writing a file', async () => {
      const partial = new Map([[1, mapping(1, '090', null)]]);
      expect(describeUnmapped(entries, partial as any, CONNECTORS.quickbooks_online).map((u) => [u.accountNumber, u.problem])).toEqual([
        ['1000', 'external account name required'], ['1200', 'no mapping'], ['3000', 'no mapping'],
      ]);
      jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 3 } as any);
      jest.spyOn(JournalEntry, 'findAll').mockResolvedValue([]);
      jest.spyOn(AccountingExportRunEntry, 'findAll').mockResolvedValue([]);
      jest.spyOn(ExternalAccountMapping, 'findAll').mockResolvedValue([]);
      const storage = fakeStorage();
      const je: any = { id: 101, entryNumber: 'JE202612-1', entryDate: new Date('2026-12-05'), description: 'x', status: 'posted', currency: 'USD', functionalCurrency: 'USD', exchangeRate: '1', metadata: {},
        lineItems: [{ lineNumber: 1, glAccountId: 1, debitAmount: '5', creditAmount: '0', glAccount: { accountNumber: '1000', accountName: 'Cash' } },
          { lineNumber: 2, glAccountId: 2, debitAmount: '0', creditAmount: '5', glAccount: { accountNumber: '1200', accountName: 'CCR' } }] };
      (JournalEntry.findAll as jest.Mock).mockResolvedValue([je]);
      const err = await runExport({ fundId: 3, target: 'xero', periodStart: '2026-12-01', periodEnd: '2026-12-31', userId: 1 }).catch((e) => e);
      expect(err).toBeInstanceOf(AccountingExportError);
      expect(err.statusCode).toBe(422);
      expect((err.details as any).unmappedAccounts).toHaveLength(2);
      expect(storage.put).not.toHaveBeenCalled();
    });

    it('exports an entry once per target unless a re-export is asked for', async () => {
      jest.spyOn(Fund, 'findByPk').mockResolvedValue({ id: 3 } as any);
      const je: any = { id: 101, entryNumber: 'JE-1', entryDate: new Date('2026-12-05'), description: 'x', status: 'posted', currency: 'USD', functionalCurrency: 'USD', exchangeRate: '1', metadata: {},
        lineItems: [{ lineNumber: 1, glAccountId: 1, debitAmount: '5', creditAmount: '0', glAccount: { accountNumber: '1000', accountName: 'Cash' } },
          { lineNumber: 2, glAccountId: 2, debitAmount: '0', creditAmount: '5', glAccount: { accountNumber: '1200', accountName: 'CCR' } }] };
      jest.spyOn(JournalEntry, 'findAll').mockResolvedValue([je]);
      jest.spyOn(AccountingExportRunEntry, 'findAll').mockResolvedValue([{ journalEntryId: 101 }] as any);
      jest.spyOn(ExternalAccountMapping, 'findAll').mockResolvedValue([mapping(1, '090', 'Cash'), mapping(2, '120', 'CCR')]);
      const storage = fakeStorage();
      const again = await runExport({ fundId: 3, target: 'netsuite', periodStart: '2026-12-01', periodEnd: '2026-12-31', userId: 1 });
      expect(again).toMatchObject({ run: null, entryCount: 0 });
      expect(storage.put).not.toHaveBeenCalled();

      await expect(runExport({ fundId: 3, target: 'netsuite', periodStart: '2026-12-01', periodEnd: '2026-12-31', userId: 1, reexport: true })).rejects.toThrow(/reason/);
      runInFakeTx();
      const { AccountingExportRun } = jest.requireActual('../src/models/AccountingExportRun');
      const runCreate = jest.spyOn(AccountingExportRun, 'create').mockImplementation((async (v: any) => ({ id: 1, ...v })) as any);
      const entryCreate = jest.spyOn(AccountingExportRunEntry, 'bulkCreate').mockResolvedValue([] as any);
      const forced = await runExport({ fundId: 3, target: 'netsuite', periodStart: '2026-12-01', periodEnd: '2026-12-31', userId: 1, reexport: true, reason: 'NetSuite import failed' });
      expect(forced.entryCount).toBe(1);
      expect(runCreate).toHaveBeenCalledWith(expect.objectContaining({ isReexport: true, reexportReason: 'NetSuite import failed', totalDebit: '5.00', totalCredit: '5.00' }), expect.anything());
      expect(entryCreate).toHaveBeenCalledWith([expect.objectContaining({ journalEntryId: 101, isReexport: true })], expect.anything());
      expect(storage.put).toHaveBeenCalledTimes(1);
    });
  });
});
