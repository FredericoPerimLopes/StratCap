import { Decimal } from 'decimal.js';
import type { MatchSuggestion } from '../../../models/BankStatementLine';

/**
 * Pure scoring for bank line -> capital call allocation / payment instruction. No database access:
 * the caller loads candidates; this decides what to propose, how confident it is, and why.
 */

export interface LineFacts {
  amount: string;
  direction: 'credit' | 'debit';
  currency: string;
  bookingDate: string;
  endToEndId?: string | null;
  reference?: string | null;
  remittanceInfo?: string | null;
  counterpartyName?: string | null;
  isReversal?: boolean;
  bankReference?: string | null;
  /** camt.053 ClrSysRef / proprietary reference (where banks put the ACH trace number). */
  clearingRef?: string | null;
}

export interface AllocationCandidate {
  allocationId: number;
  capitalActivityId: number;
  eventNumber: string;
  investorEntityId: number;
  investorName: string;
  investorLegalName?: string | null;
  currency: string;
  /** allocationAmount - paidAmount, 2dp. */
  outstanding: string;
  eventDate?: string | null;
  dueDate?: string | null;
}

export interface InstructionCandidate {
  instructionId: number;
  endToEndId: string;
  /** NACHA entry trace number (ACH files carry this, not the EndToEndId). */
  traceNumber?: string | null;
  amount: string;
  currency: string;
  status: string;
  beneficiaryName?: string | null;
  createdDate?: string | null;
}

export const AUTO_CONFIRM_MIN_CONFIDENCE = 95;
const MAX_SUGGESTIONS = 5;
const MAX_COMBO_ALLOCATIONS = 10;

const GENERIC_WORDS = new Set([
  'the', 'and', 'of', 'llc', 'inc', 'ltd', 'lp', 'llp', 'plc', 'fund', 'funds', 'capital', 'partners', 'partner',
  'holdings', 'holding', 'trust', 'company', 'corp', 'corporation', 'group', 'limited', 'gmbh', 'investments',
  'investment', 'management', 'pension', 'foundation', 'family', 'office', 'bank', 'payment', 'transfer', 'wire',
]);

export function nameTokens(name: string | null | undefined): string[] {
  return Array.from(new Set(
    String(name || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !GENERIC_WORDS.has(t)),
  ));
}

const squash = (s: string | null | undefined) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** 'strong' = every distinctive token of the investor name appears in the bank text. */
export function nameMatch(investorNames: Array<string | null | undefined>, bankText: string): 'strong' | 'partial' | 'none' {
  const haystack = new Set(nameTokens(bankText));
  let best: 'strong' | 'partial' | 'none' = 'none';
  for (const name of investorNames) {
    const tokens = nameTokens(name);
    if (!tokens.length) continue;
    const hits = tokens.filter((t) => haystack.has(t)).length;
    if (hits === tokens.length) return 'strong';
    if (hits > 0 && hits * 2 >= tokens.length) best = 'partial';
  }
  return best;
}

/** The capital call number appears in the remittance text, ignoring punctuation and case. */
export function referencesEvent(eventNumber: string, bankText: string): boolean {
  const needle = squash(eventNumber);
  return needle.length >= 3 && squash(bankText).includes(needle);
}

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

const bankText = (line: LineFacts) => [line.counterpartyName, line.remittanceInfo, line.reference].filter(Boolean).join(' ');

interface ScoredAllocation {
  candidate: AllocationCandidate;
  confidence: number;
  reasons: string[];
  exactAmount: boolean;
  strongReference: boolean;
  amount: string;
}

export function scoreAllocation(line: LineFacts, cand: AllocationCandidate): ScoredAllocation | null {
  if (line.direction !== 'credit' || line.currency !== cand.currency) return null;
  const amount = new Decimal(line.amount);
  const outstanding = new Decimal(cand.outstanding);
  if (outstanding.lte(0) || amount.gt(outstanding)) return null;

  const text = bankText(line);
  const reasons: string[] = [];
  let score = 0;
  const exactAmount = amount.equals(outstanding);
  if (exactAmount) {
    score += 45;
    reasons.push(`Amount ${amount.toFixed(2)} equals the outstanding balance of call ${cand.eventNumber}`);
  } else {
    score += 10;
    reasons.push(`Partial payment: ${amount.toFixed(2)} of ${outstanding.toFixed(2)} outstanding`);
  }
  const ref = referencesEvent(cand.eventNumber, text);
  if (ref) {
    score += 25;
    reasons.push(`Remittance text references capital call ${cand.eventNumber}`);
  }
  const name = nameMatch([cand.investorName, cand.investorLegalName], text);
  if (name === 'strong') {
    score += 25;
    reasons.push(`Payer matches investor "${cand.investorName}"`);
  } else if (name === 'partial') {
    score += 10;
    reasons.push(`Payer partly matches investor "${cand.investorName}"`);
  }
  if (cand.dueDate || cand.eventDate) {
    const start = cand.eventDate || cand.dueDate!;
    const end = cand.dueDate || cand.eventDate!;
    if (daysBetween(line.bookingDate, start) >= -7 && daysBetween(line.bookingDate, end) <= 45) {
      score += 5;
      reasons.push('Received within the call window');
    } else {
      score -= 10;
      reasons.push('Received outside the call window');
    }
  }
  // An anonymous partial amount is noise, not a suggestion.
  if (!exactAmount && !ref && name === 'none') return null;
  return {
    candidate: cand,
    confidence: Math.max(0, Math.min(100, score)),
    reasons,
    exactAmount,
    strongReference: ref && name === 'strong',
    amount: amount.toFixed(2),
  };
}

/** Subsets (size >= 2) of one investor's open allocations whose outstanding balances add up to the line. */
function findCombinations(amount: Decimal, cands: AllocationCandidate[]): AllocationCandidate[][] {
  const pool = cands.slice(0, MAX_COMBO_ALLOCATIONS);
  const out: AllocationCandidate[][] = [];
  const total = 1 << pool.length;
  for (let mask = 1; mask < total && out.length < 3; mask++) {
    if ((mask & (mask - 1)) === 0) continue; // single allocations are scored separately
    let sum = new Decimal(0);
    const picked: AllocationCandidate[] = [];
    for (let i = 0; i < pool.length; i++) {
      if (mask & (1 << i)) {
        sum = sum.plus(pool[i].outstanding);
        picked.push(pool[i]);
      }
    }
    if (sum.equals(amount)) out.push(picked);
  }
  return out;
}

export function proposeAllocationMatches(line: LineFacts, candidates: AllocationCandidate[]): MatchSuggestion[] {
  if (line.direction !== 'credit' || line.isReversal) return [];
  const scored = candidates.map((c) => scoreAllocation(line, c)).filter((s): s is ScoredAllocation => s !== null);
  const suggestions: MatchSuggestion[] = scored.map((s) => ({
    targets: [{ targetType: 'capital_allocation', targetId: s.candidate.allocationId, amount: s.amount, label: `${s.candidate.eventNumber} / ${s.candidate.investorName}` }],
    confidence: s.confidence,
    reasons: s.reasons,
  }));

  const text = bankText(line);
  const byInvestor = new Map<number, AllocationCandidate[]>();
  for (const c of candidates) {
    if (c.currency !== line.currency || new Decimal(c.outstanding).lte(0)) continue;
    byInvestor.set(c.investorEntityId, [...(byInvestor.get(c.investorEntityId) || []), c]);
  }
  for (const group of byInvestor.values()) {
    if (group.length < 2 || nameMatch([group[0].investorName, group[0].investorLegalName], text) === 'none') continue;
    for (const combo of findCombinations(new Decimal(line.amount), group)) {
      const refHit = combo.some((c) => referencesEvent(c.eventNumber, text));
      suggestions.push({
        targets: combo.map((c) => ({ targetType: 'capital_allocation' as const, targetId: c.allocationId, amount: new Decimal(c.outstanding).toFixed(2), label: `${c.eventNumber} / ${c.investorName}` })),
        confidence: refHit ? 75 : 60,
        reasons: [
          `Line equals the sum of ${combo.length} open allocations for "${group[0].investorName}" (${combo.map((c) => c.eventNumber).join(', ')})`,
          ...(refHit ? ['Remittance text references one of the calls'] : []),
        ],
      });
    }
  }

  // Auto-confirm only an exact, unambiguous match: one candidate with the exact amount, strongly
  // referenced (call number and payer name), and no alternative combination explaining the line.
  const exact = scored.filter((s) => s.exactAmount);
  const multi = suggestions.some((s) => s.targets.length > 1);
  if (exact.length === 1 && exact[0].strongReference && !multi && exact[0].confidence >= AUTO_CONFIRM_MIN_CONFIDENCE) {
    const auto = suggestions.find((s) => s.targets.length === 1 && s.targets[0].targetId === exact[0].candidate.allocationId);
    if (auto) auto.autoConfirmable = true;
  }
  return suggestions.sort((a, b) => b.confidence - a.confidence).slice(0, MAX_SUGGESTIONS);
}

/** The 15-digit ACH trace number appears as a whole number anywhere in the line's references or text. */
export function mentionsTrace(line: LineFacts, trace: string | null | undefined): boolean {
  const t = String(trace || '').trim();
  if (!/^\d{15}$/.test(t)) return false;
  const text = [line.endToEndId, line.reference, line.bankReference, line.clearingRef, line.remittanceInfo].filter(Boolean).join(' ');
  return (text.match(/\d+/g) ?? ([] as string[])).includes(t);
}

export function proposeInstructionMatches(line: LineFacts, candidates: InstructionCandidate[]): MatchSuggestion[] {
  const amount = new Decimal(line.amount);
  const e2e = (line.endToEndId || '').trim().toLowerCase();
  const text = bankText(line);
  const out: MatchSuggestion[] = [];
  // Outbound lines settle sent payments; inbound lines carrying an outbound EndToEndId are returns.
  const action: 'settle' | 'return' = line.direction === 'debit' ? 'settle' : 'return';
  const eligible = (status: string) => (action === 'settle' ? ['included', 'sent'].includes(status) : ['included', 'sent', 'settled'].includes(status));

  for (const c of candidates) {
    if (!eligible(c.status) || c.currency !== line.currency) continue;
    const sameAmount = amount.equals(c.amount);
    const idHit = e2e !== '' && e2e === c.endToEndId.trim().toLowerCase();
    const traceHit = !idHit && mentionsTrace(line, c.traceNumber);
    // An ACH trace number identifies the entry as precisely as an EndToEndId does.
    const e2eHit = idHit || traceHit;
    if (action === 'return' && !e2eHit) continue;
    const reasons: string[] = [];
    let score = 0;
    if (idHit) {
      score += 55;
      reasons.push(`EndToEndId ${c.endToEndId} matches the payment instruction`);
    } else if (traceHit) {
      score += 55;
      reasons.push(`ACH trace number ${c.traceNumber} matches the payment instruction`);
    }
    if (sameAmount) {
      score += 45;
      reasons.push(`Amount ${amount.toFixed(2)} equals the instruction amount`);
    } else if (!e2eHit) {
      continue;
    } else {
      score -= 25;
      reasons.push(`Amount differs: line ${amount.toFixed(2)}, instruction ${new Decimal(c.amount).toFixed(2)}`);
    }
    if (!e2eHit) {
      const name = nameMatch([c.beneficiaryName], text);
      if (name === 'strong') {
        score += 25;
        reasons.push(`Beneficiary matches "${c.beneficiaryName}"`);
      } else if (name === 'partial') {
        score += 10;
        reasons.push(`Beneficiary partly matches "${c.beneficiaryName}"`);
      }
      if (c.createdDate) {
        const d = daysBetween(line.bookingDate, c.createdDate);
        if (d >= 0 && d <= 10) {
          score += 5;
          reasons.push('Booked within 10 days of the instruction');
        }
      }
    }
    if (action === 'return') reasons.push(`Inbound line carries the outbound ${idHit ? 'EndToEndId' : 'trace number'}: payment returned`);
    out.push({
      targets: [{ targetType: 'payment_instruction', targetId: c.instructionId, amount: amount.toFixed(2), action, label: c.endToEndId }],
      confidence: Math.max(0, Math.min(100, score)),
      reasons,
      autoConfirmable: false,
    });
  }
  const top = out.sort((a, b) => b.confidence - a.confidence);
  const exactE2e = top.filter((s) => s.confidence === 100);
  // Settlement auto-confirms on a unique EndToEndId + exact amount. Returns always go to a human.
  if (action === 'settle' && exactE2e.length === 1) exactE2e[0].autoConfirmable = true;
  return top.slice(0, MAX_SUGGESTIONS);
}
