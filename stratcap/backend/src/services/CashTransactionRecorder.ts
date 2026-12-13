import { Decimal } from 'decimal.js';
import type { Transaction as SequelizeTransaction } from 'sequelize';
import Transaction from '../models/Transaction';
import logger from '../utils/logger';

export interface CashTransactionInput {
  fundId: number;
  commitmentId: number;
  capitalActivityId?: number;
  transactionType: 'capital_call' | 'distribution';
  amount: Decimal.Value;
  transactionDate: Date;
  effectiveDate?: Date;
  description: string;
  /** Unique per cash movement; a row with the same code is not written twice. */
  transactionCode: string;
  batchId?: string;
  referenceNumber?: string;
  metadata?: Record<string, any>;
}

/**
 * Persist an investor cash flow as a Transactions row, the ledger that /transactions,
 * TVPI/DPI/RVPI/MOIC and called-capital analytics read.
 *
 * Fund perspective: a capital call payment is cash in (debit), a distribution is cash out (credit).
 * Amounts are stored positive. Best effort: a failure is logged and returns null rather than
 * failing the payment that triggered it. Idempotent on transactionCode.
 */
export async function safeRecordCashTransaction(
  input: CashTransactionInput,
  transaction?: SequelizeTransaction
): Promise<Transaction | null> {
  try {
    const amount = new Decimal(input.amount || 0).toDecimalPlaces(2);
    if (!amount.isFinite() || amount.lte(0)) return null;
    if (!Number.isInteger(input.fundId) || !Number.isInteger(input.commitmentId)) return null;

    const existing = await Transaction.findOne({
      // A reversed row does not count: the same payment may be recorded again after a reversal.
      where: { transactionCode: input.transactionCode, fundId: input.fundId, isReversed: false },
      transaction,
    });
    if (existing) return existing;

    return await Transaction.create({
      fundId: input.fundId,
      commitmentId: input.commitmentId,
      capitalActivityId: input.capitalActivityId,
      transactionType: input.transactionType,
      direction: input.transactionType === 'capital_call' ? 'debit' : 'credit',
      amount: amount.toFixed(2),
      currency: 'USD',
      transactionDate: input.transactionDate,
      effectiveDate: input.effectiveDate ?? input.transactionDate,
      description: input.description.slice(0, 255),
      transactionCode: input.transactionCode,
      batchId: input.batchId,
      referenceNumber: input.referenceNumber,
      isReversed: false,
      metadata: { source: 'operational', ...(input.metadata || {}) },
    }, { transaction });
  } catch (error) {
    logger.error('Recording cash transaction failed', {
      transactionType: input.transactionType,
      fundId: input.fundId,
      commitmentId: input.commitmentId,
      transactionCode: input.transactionCode,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
