import { Decimal } from 'decimal.js';
import type { PaymentException, PaymentFileFormat } from '../../models/PaymentBatch';
import type { PaymentSourceType } from '../../models/PaymentInstruction';
import { coolingOffUntil } from './bankDetails';

/**
 * Decide, for each payable, whether it goes into the batch or onto its exception list. Pure:
 * every input (accounts, live claims, clock, cooling-off hours) is passed in.
 */

export interface Payable {
  sourceType: PaymentSourceType;
  sourceId: number | null;
  sourceKey: string;
  investorEntityId: number;
  investorName: string;
  investorType?: string | null;
  investorCountry?: string | null;
  amount: string;
  currency: string;
  remittanceInfo: string;
  sourceRefs: Record<string, unknown>;
  /** Set when the source itself says this payable must not be paid (e.g. a cancelled allocation). */
  blockedReason?: { reason: string; detail: string } | null;
}

export interface AccountCandidate {
  id: number;
  investorEntityId: number;
  currency: string;
  paymentRail: string;
  status: string;
  activatedAt: Date | null;
}

export interface ClassifiedPayable {
  payable: Payable;
  account: AccountCandidate;
}

export interface ClassificationInput {
  payables: Payable[];
  /** Active accounts only, any currency. */
  activeAccounts: AccountCandidate[];
  format: PaymentFileFormat;
  currency: string;
  /** sourceKey -> batch id of a live instruction already claiming it. */
  liveClaims: Map<string, number>;
  /** `${investorEntityId}:${currency}` with an open wire-change request: the account on file may be stale. */
  pendingWireChanges?: Set<string>;
  now: Date;
  coolingOffHours: number;
  /** Bank account id -> what came back (an earlier payment to that account was returned). */
  returnedAccounts?: Map<number, string>;
  /** Explicit, recorded override: pay accounts with an earlier return anyway. */
  allowPreviouslyReturned?: boolean;
}

export const RAILS_BY_FORMAT: Record<PaymentFileFormat, string[]> = {
  nacha: ['ach'],
  pain001: ['sepa', 'swift', 'wire'],
};

export const NACHA_MAX_ENTRY = new Decimal('99999999.99');

export function classifyPayables(input: ClassificationInput): {
  included: ClassifiedPayable[];
  exceptions: PaymentException[];
  /** Included only because of allowPreviouslyReturned. */
  overriddenReturns: ClassifiedPayable[];
} {
  const included: ClassifiedPayable[] = [];
  const overriddenReturns: ClassifiedPayable[] = [];
  const exceptions: PaymentException[] = [];
  const allowedRails = RAILS_BY_FORMAT[input.format];

  for (const payable of input.payables) {
    const amount = new Decimal(payable.amount);
    const base = {
      investorEntityId: payable.investorEntityId,
      investorName: payable.investorName,
      amount: amount.toFixed(2),
      currency: payable.currency,
      sourceKey: payable.sourceKey,
    };
    const except = (reason: string, detail: string, extra: Partial<PaymentException> = {}) =>
      exceptions.push({ ...base, reason, detail, ...extra });

    if (payable.blockedReason) {
      except(payable.blockedReason.reason, payable.blockedReason.detail);
      continue;
    }
    if (amount.lte(0)) {
      except('non_positive_amount', 'Net amount payable is zero or negative');
      continue;
    }
    const claimedBy = input.liveClaims.get(payable.sourceKey);
    if (claimedBy !== undefined) {
      except('already_in_batch', `Already in payment batch ${claimedBy}`, { existingBatchId: claimedBy });
      continue;
    }
    if (payable.currency !== input.currency) {
      except('currency_mismatch', `Payable is in ${payable.currency}, the batch pays ${input.currency}`);
      continue;
    }
    const mine = input.activeAccounts.filter((a) => a.investorEntityId === payable.investorEntityId && a.status === 'active');
    const account = mine.find((a) => a.currency === input.currency);
    if (!account) {
      if (mine.length) {
        except('currency_mismatch', `No active ${input.currency} account; active accounts are in ${mine.map((a) => a.currency).join(', ')}`);
      } else {
        except('no_active_account', 'No active, verified bank account on file');
      }
      continue;
    }
    if (input.pendingWireChanges?.has(`${payable.investorEntityId}:${input.currency}`)) {
      except('wire_change_pending', 'A change of wire instructions is in progress; the account on file may be stale', {
        bankAccountId: account.id,
      });
      continue;
    }
    const until = coolingOffUntil(account.activatedAt, input.coolingOffHours);
    if (until && until.getTime() > input.now.getTime()) {
      except('cooling_off', `Account changed recently; payable after ${until.toISOString()}`, {
        bankAccountId: account.id,
        coolingOffUntil: until.toISOString(),
      });
      continue;
    }
    if (!allowedRails.includes(account.paymentRail)) {
      except('rail_not_supported', `A ${input.format} file cannot carry a ${account.paymentRail} payment`, { bankAccountId: account.id });
      continue;
    }
    if (input.format === 'nacha' && amount.gt(NACHA_MAX_ENTRY)) {
      except('amount_exceeds_format_limit', 'Amount exceeds the NACHA single-entry limit', { bankAccountId: account.id });
      continue;
    }
    const returned = input.returnedAccounts?.get(account.id);
    if (returned) {
      if (!input.allowPreviouslyReturned) {
        except('previous_payment_returned', `Previous payment to this account was returned (${returned}). Verify new wire instructions, or include it with an explicit override and reason`, {
          bankAccountId: account.id,
        });
        continue;
      }
      overriddenReturns.push({ payable, account });
    }
    included.push({ payable, account });
  }
  return { included, exceptions, overriddenReturns };
}
