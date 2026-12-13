import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import sequelize from '../../../db/database';
import CapitalAllocation from '../../../models/CapitalAllocation';
import CapitalActivity from '../../../models/CapitalActivity';
import InvestorEntity from '../../../models/InvestorEntity';
import PaymentInstruction from '../../../models/PaymentInstruction';
import BankStatementLine, { MatchSuggestion, MatchTargetRef } from '../../../models/BankStatementLine';
import BankLineApplication from '../../../models/BankLineApplication';
import logger from '../../../utils/logger';
import { applyTargetsToLine, unapplyLine } from './applyMatches';
import {
  AllocationCandidate,
  InstructionCandidate,
  LineFacts,
  proposeAllocationMatches,
  proposeInstructionMatches,
} from './matchingEngine';
import { ReconciliationError } from './types';

const isoDate = (d: Date | string | null | undefined): string | null => {
  if (!d) return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

export async function loadAllocationCandidates(fundId: number): Promise<AllocationCandidate[]> {
  const rows = await CapitalAllocation.findAll({
    where: { fundId, status: { [Op.notIn]: ['paid', 'waived'] } },
    include: [
      { model: CapitalActivity, as: 'capitalActivity', where: { eventType: 'capital_call', status: { [Op.in]: ['approved', 'completed'] } }, required: true },
      { model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name', 'legalName'], required: false },
    ],
  });
  return rows
    .map((a: any) => ({
      allocationId: a.id,
      capitalActivityId: a.capitalActivityId,
      eventNumber: a.capitalActivity.eventNumber,
      investorEntityId: a.investorEntityId,
      investorName: a.investorEntity?.name || `Investor ${a.investorEntityId}`,
      investorLegalName: a.investorEntity?.legalName ?? null,
      currency: String(a.capitalActivity.currency || 'USD').toUpperCase(),
      outstanding: new Decimal(a.allocationAmount).minus(a.paidAmount || 0).toFixed(2),
      eventDate: isoDate(a.capitalActivity.eventDate),
      dueDate: isoDate(a.dueDate || a.capitalActivity.dueDate),
    }))
    .filter((c) => new Decimal(c.outstanding).gt(0));
}

export async function loadInstructionCandidates(fundId: number): Promise<InstructionCandidate[]> {
  const rows = await PaymentInstruction.findAll({
    where: { fundId, status: { [Op.in]: ['included', 'sent', 'settled'] } },
  });
  return rows.map((p) => ({
    instructionId: p.id,
    endToEndId: p.endToEndId,
    traceNumber: p.traceNumber ?? null,
    amount: new Decimal(p.amount).toFixed(2),
    currency: String(p.currency).toUpperCase(),
    status: p.status,
    beneficiaryName: p.creditorName,
    createdDate: isoDate(p.createdAt),
  }));
}

const factsOf = (line: BankStatementLine): LineFacts => ({
  amount: line.amount,
  direction: line.direction,
  currency: line.currency,
  bookingDate: line.bookingDate,
  endToEndId: line.endToEndId,
  reference: line.reference,
  remittanceInfo: line.remittanceInfo,
  counterpartyName: line.counterpartyName,
  isReversal: line.isReversal,
  bankReference: line.bankReference,
  clearingRef: typeof line.rawData?.clearingRef === 'string' ? line.rawData.clearingRef : null,
});

export function suggestFor(line: BankStatementLine, allocations: AllocationCandidate[], instructions: InstructionCandidate[]): MatchSuggestion[] {
  const facts = factsOf(line);
  if (facts.direction === 'debit') return proposeInstructionMatches(facts, instructions);
  const returns = proposeInstructionMatches(facts, instructions);
  return [...returns, ...proposeAllocationMatches(facts, allocations)].sort((a, b) => b.confidence - a.confidence).slice(0, 5);
}

async function lockLine(lineId: number, transaction: any): Promise<BankStatementLine> {
  const line = await BankStatementLine.findByPk(lineId, { transaction, lock: transaction.LOCK.UPDATE });
  if (!line) throw new ReconciliationError('Bank statement line not found', 404);
  return line;
}

async function confirmTargets(
  lineId: number,
  targets: MatchTargetRef[],
  userId: number | null,
  meta: { confidence: number | null; reasons: string[] },
): Promise<BankStatementLine> {
  return sequelize.transaction(async (transaction) => {
    const line = await lockLine(lineId, transaction);
    if (line.matchStatus === 'matched') throw new ReconciliationError('Line is already matched; unmatch it first', 409);
    if (line.matchStatus === 'ignored') throw new ReconciliationError('Line is ignored; unmatch it first', 409);
    const apps = await applyTargetsToLine(line, targets, userId, transaction);
    await line.update({
      matchStatus: 'matched',
      matchedTargetType: targets[0].targetType,
      matchedTargetId: targets[0].targetId,
      matchedAmount: apps.reduce((s, a) => s.plus(a.amount), new Decimal(0)).toFixed(2),
      matchConfidence: meta.confidence,
      matchReasons: meta.reasons,
      matchedBy: userId,
      matchedAt: new Date(),
    }, { transaction });
    return line;
  });
}

/**
 * Propose matches for open lines of a fund (optionally only some lines). Exact, unambiguous
 * matches are applied immediately; everything else is stored as suggestions for a human.
 */
export async function runMatching(fundId: number, lineIds?: number[]): Promise<{ autoMatched: number; suggested: number; unmatched: number }> {
  const where: any = { fundId, matchStatus: { [Op.in]: ['unmatched', 'suggested'] } };
  if (lineIds) where.id = { [Op.in]: lineIds };
  const lines = await BankStatementLine.findAll({ where, order: [['bookingDate', 'ASC'], ['id', 'ASC']] });
  let allocations = await loadAllocationCandidates(fundId);
  let instructions = await loadInstructionCandidates(fundId);
  const counts = { autoMatched: 0, suggested: 0, unmatched: 0 };

  for (const line of lines) {
    const suggestions = suggestFor(line, allocations, instructions);
    // A line a person has unmatched or touched is never auto-applied again.
    const auto = !line.matchedBy && suggestions[0]?.autoConfirmable ? suggestions[0] : null;
    if (auto) {
      try {
        await confirmTargets(line.id, auto.targets, null, {
          confidence: auto.confidence,
          reasons: ['Auto-confirmed: exact amount, unique candidate, strong reference', ...auto.reasons],
        });
        counts.autoMatched++;
        allocations = await loadAllocationCandidates(fundId);
        instructions = await loadInstructionCandidates(fundId);
        continue;
      } catch (error) {
        logger.warn(`Auto-match of bank line ${line.id} failed; left as a suggestion: ${error instanceof Error ? error.message : error}`);
      }
    }
    const status = suggestions.length ? 'suggested' : 'unmatched';
    await line.update({
      matchStatus: status,
      suggestions: suggestions.map((s) => ({ ...s, autoConfirmable: false })),
      matchConfidence: suggestions[0]?.confidence ?? null,
      matchReasons: suggestions[0]?.reasons ?? null,
    });
    counts[status === 'suggested' ? 'suggested' : 'unmatched']++;
  }
  return counts;
}

export async function confirmSuggestion(lineId: number, index: number, userId: number): Promise<BankStatementLine> {
  const line = await BankStatementLine.findByPk(lineId);
  if (!line) throw new ReconciliationError('Bank statement line not found', 404);
  const suggestion = (line.suggestions || [])[index];
  if (!suggestion) throw new ReconciliationError(`Line ${lineId} has no suggestion #${index}`, 404);
  return confirmTargets(lineId, suggestion.targets, userId, {
    confidence: suggestion.confidence,
    reasons: ['Confirmed by user', ...suggestion.reasons],
  });
}

export async function manualMatch(lineId: number, targets: MatchTargetRef[], userId: number): Promise<BankStatementLine> {
  return confirmTargets(lineId, targets, userId, { confidence: null, reasons: ['Matched manually'] });
}

export async function unmatchLine(lineId: number, reason: string, userId: number): Promise<BankStatementLine> {
  const line = await sequelize.transaction(async (transaction) => {
    const l = await lockLine(lineId, transaction);
    if (l.matchStatus === 'matched') {
      await unapplyLine(l, reason, userId, transaction);
    }
    await l.update({
      matchStatus: 'unmatched',
      matchedTargetType: null,
      matchedTargetId: null,
      matchedAmount: '0.00',
      matchConfidence: null,
      matchReasons: [`Unmatched by user: ${reason}`],
      suggestions: [],
      ignoredReason: null,
      matchedBy: userId,
      matchedAt: new Date(),
    }, { transaction });
    return l;
  });
  return line;
}

export async function ignoreLine(lineId: number, reason: string, userId: number): Promise<BankStatementLine> {
  return sequelize.transaction(async (transaction) => {
    const line = await lockLine(lineId, transaction);
    if (line.matchStatus === 'matched') throw new ReconciliationError('Line is matched; unmatch it before ignoring', 409);
    await line.update({
      matchStatus: 'ignored',
      ignoredReason: reason,
      suggestions: [],
      matchedBy: userId,
      matchedAt: new Date(),
    }, { transaction });
    return line;
  });
}

export async function lineApplications(lineId: number) {
  return BankLineApplication.findAll({ where: { statementLineId: lineId }, order: [['id', 'ASC']] });
}
