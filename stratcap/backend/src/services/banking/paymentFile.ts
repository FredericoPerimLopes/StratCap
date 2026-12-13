import crypto from 'crypto';
import { Decimal } from 'decimal.js';
import type FundBankProfile from '../../models/FundBankProfile';
import type { FundBankProfileSecrets } from '../../models/FundBankProfile';
import type PaymentBatch from '../../models/PaymentBatch';
import type PaymentInstruction from '../../models/PaymentInstruction';
import { getStorage } from '../storage';
import { buildNachaFile, centsToDecimalString, toCents } from './nacha';
import { buildPain001, Pain001Rail } from './pain001';

/** Bank details frozen onto an instruction at release (stored encrypted). */
export interface InstructionSnapshot {
  bankAccountId: number;
  accountHolderName: string;
  bankName: string;
  bankCountry: string;
  paymentRail: string;
  accountType: 'checking' | 'savings' | null;
  accountNumber: string | null;
  routingNumber: string | null;
  iban: string | null;
  swiftBic: string | null;
  intermediaryBic: string | null;
  creditorCountry: string | null;
  investorType: string | null;
  takenAt: string;
}

export interface SnapshotInstruction {
  instruction: Pick<PaymentInstruction, 'id' | 'endToEndId' | 'amount' | 'currency' | 'investorEntityId' | 'remittanceInfo'>;
  snapshot: InstructionSnapshot;
}

export interface GeneratedFile {
  content: Buffer;
  fileName: string;
  contentType: string;
  sha256: string;
  totalAmount: string;
  traceNumbers: Record<string, string>;
  summary: Record<string, unknown>;
}

export class PaymentFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaymentFileError';
  }
}

export const sha256 = (buf: Buffer): string => crypto.createHash('sha256').update(buf).digest('hex');

const fileIdModifier = (batchId: number): string => String.fromCharCode(65 + (batchId % 26));

/** Build the bank file for a batch from its snapshots. Pure apart from the clock passed in. */
export function generatePaymentFile(
  batch: Pick<PaymentBatch, 'id' | 'reference' | 'format' | 'currency' | 'totalAmount' | 'requestedExecutionDate'>,
  profile: Pick<FundBankProfile, 'companyName' | 'originatorName' | 'odfiBankName' | 'companyEntryDescription' | 'nachaOffsetEntry' | 'debtorName' | 'debtorBic' | 'debtorCountry'>,
  secrets: FundBankProfileSecrets,
  items: SnapshotInstruction[],
  now: Date,
): GeneratedFile {
  if (!items.length) throw new PaymentFileError('The batch has no instructions');
  const expectedCents = toCents(new Decimal(batch.totalAmount).toFixed(2));

  if (batch.format === 'nacha') {
    if (!secrets.odfiRoutingNumber || !secrets.immediateOrigin || !secrets.companyIdentification) {
      throw new PaymentFileError('Fund bank profile is missing NACHA originator details');
    }
    const result = buildNachaFile({
      originator: {
        odfiRoutingNumber: secrets.odfiRoutingNumber,
        odfiBankName: profile.odfiBankName || '',
        immediateOrigin: secrets.immediateOrigin,
        immediateOriginName: profile.originatorName,
        companyName: profile.companyName,
        companyIdentification: secrets.companyIdentification,
        companyEntryDescription: profile.companyEntryDescription || 'DISTRIB',
        offsetAccountNumber: profile.nachaOffsetEntry ? secrets.odfiAccountNumber ?? null : null,
      },
      entries: items.map(({ instruction, snapshot }) => {
        if (snapshot.paymentRail !== 'ach' || !snapshot.routingNumber || !snapshot.accountNumber) {
          throw new PaymentFileError(`Instruction ${instruction.id}: account cannot be paid by ACH`);
        }
        return {
          ref: instruction.id,
          secCode: snapshot.investorType === 'individual' ? 'PPD' as const : 'CCD' as const,
          receiverName: snapshot.accountHolderName,
          receiverId: `INV${instruction.investorEntityId}`,
          routingNumber: snapshot.routingNumber,
          accountNumber: snapshot.accountNumber,
          accountType: snapshot.accountType ?? 'checking',
          amount: new Decimal(instruction.amount).toFixed(2),
        };
      }),
      effectiveEntryDate: String(batch.requestedExecutionDate).slice(0, 10),
      createdAt: now,
      fileIdModifier: fileIdModifier(batch.id),
      referenceCode: `PB${batch.id}`,
    });
    if (result.totalCreditCents !== expectedCents) {
      throw new PaymentFileError(`NACHA credit total ${centsToDecimalString(result.totalCreditCents)} differs from batch total ${batch.totalAmount}`);
    }
    const content = Buffer.from(result.content, 'ascii');
    return {
      content,
      fileName: `${batch.reference}.ach`,
      contentType: 'text/plain',
      sha256: sha256(content),
      totalAmount: centsToDecimalString(result.totalCreditCents),
      traceNumbers: result.traceNumbers,
      summary: {
        format: 'nacha',
        entryAddendaCount: result.entryAddendaCount,
        entryHash: result.entryHash,
        batchCount: result.batchCount,
        blockCount: result.blockCount,
        totalCredit: centsToDecimalString(result.totalCreditCents),
        totalDebit: centsToDecimalString(result.totalDebitCents),
      },
    };
  }

  const result = buildPain001({
    messageId: batch.reference,
    createdAt: now,
    initiatingPartyName: profile.originatorName,
    requestedExecutionDate: String(batch.requestedExecutionDate).slice(0, 10),
    debtor: {
      name: profile.debtorName || profile.originatorName,
      iban: secrets.debtorIban ?? null,
      accountNumber: secrets.debtorAccountNumber ?? secrets.odfiAccountNumber ?? null,
      bic: profile.debtorBic ?? null,
      routingNumber: secrets.odfiRoutingNumber ?? null,
      country: profile.debtorCountry ?? null,
      currency: batch.currency,
    },
    transactions: items.map(({ instruction, snapshot }) => {
      if (!['sepa', 'swift', 'wire'].includes(snapshot.paymentRail)) {
        throw new PaymentFileError(`Instruction ${instruction.id}: ${snapshot.paymentRail} cannot be paid by pain.001`);
      }
      return {
        instrId: `PI${instruction.id}`,
        endToEndId: instruction.endToEndId,
        amount: new Decimal(instruction.amount).toFixed(2),
        currency: instruction.currency,
        rail: snapshot.paymentRail as Pain001Rail,
        creditorName: snapshot.accountHolderName,
        creditorCountry: snapshot.creditorCountry,
        iban: snapshot.iban,
        accountNumber: snapshot.accountNumber,
        bic: snapshot.swiftBic,
        routingNumber: snapshot.routingNumber,
        intermediaryBic: snapshot.intermediaryBic,
        remittanceInfo: instruction.remittanceInfo ?? null,
      };
    }),
  });
  if (!new Decimal(result.controlSum).eq(new Decimal(batch.totalAmount))) {
    throw new PaymentFileError(`pain.001 control sum ${result.controlSum} differs from batch total ${batch.totalAmount}`);
  }
  const content = Buffer.from(result.xml, 'utf8');
  return {
    content,
    fileName: `${batch.reference}.xml`,
    contentType: 'application/xml',
    sha256: sha256(content),
    totalAmount: result.controlSum,
    traceNumbers: {},
    summary: {
      format: 'pain.001.001.03',
      messageId: result.messageId,
      numberOfTransactions: result.numberOfTransactions,
      controlSum: result.controlSum,
      paymentInfos: result.paymentInfos,
    },
  };
}

export async function storePaymentFile(fundId: number, batchId: number, file: GeneratedFile) {
  const storage = getStorage();
  const ext = file.fileName.endsWith('.xml') ? 'xml' : 'ach';
  const key = `payments/fund-${fundId}/batch-${batchId}/${crypto.randomUUID()}.${ext}`;
  const stored = await storage.put(key, file.content, {
    contentType: file.contentType,
    contentLength: file.content.length,
    metadata: { sha256: file.sha256, batch: String(batchId) },
  });
  if (stored.checksum && stored.checksum !== file.sha256) throw new PaymentFileError('Stored file checksum mismatch');
  return { driver: stored.driver, key: stored.key, size: stored.size };
}
