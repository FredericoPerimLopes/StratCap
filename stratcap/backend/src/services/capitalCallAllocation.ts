import { Decimal } from 'decimal.js';
import { AppError } from '../middleware/errorHandler';

export interface CallableCommitment {
  commitmentAmount: Decimal.Value;
  unfundedCommitment: Decimal.Value;
}

// A share is the call times the unfunded amount, divided by the unfunded total. The default 20
// digits are too few for that product, and multiplying by a rounded fraction such as 1/3 turned a
// share of exactly 100,000.00 into 99,999.99.
const Exact = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_DOWN });

export interface PlannedCall<C> {
  commitment: C;
  unfundedAmount: Decimal;
  allocationPercentage: Decimal;
  amount: Decimal;
}

/**
 * Splits a capital call across commitments in proportion to what each still has unfunded.
 * Amounts are whole cents, never above a commitment's unfunded amount, and add up to the call;
 * a call larger than the unfunded total is refused. No database access: CapitalCallService stores
 * what this returns.
 */
export function planProRataCall<C extends CallableCommitment>(
  commitments: C[],
  totalAmount: Decimal
): { totalUnfunded: Decimal; planned: PlannedCall<C>[] } {
  const totalUnfunded = commitments.reduce(
    (sum, commitment) => sum.add(new Decimal(commitment.unfundedCommitment)),
    new Decimal(0)
  );

  if (totalUnfunded.isZero()) {
    throw new AppError('No unfunded commitments available for allocation', 400);
  }

  const targetTotal = totalAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (targetTotal.gt(totalUnfunded)) {
    throw new AppError(
      `The call of ${targetTotal.toFixed(2)} is larger than the ${totalUnfunded.toFixed(2)} still unfunded on the commitments it covers`,
      400
    );
  }

  // 1. Compute cent-rounded (rounded down) pro-rata amounts, capped at each unfunded commitment
  const planned = commitments
    .map(commitment => {
      const unfundedAmount = new Decimal(commitment.unfundedCommitment || 0);
      const allocationPercentage = unfundedAmount.isZero() ? new Decimal(0) : unfundedAmount.div(totalUnfunded);
      const share = new Exact(targetTotal).mul(unfundedAmount).div(totalUnfunded).toDecimalPlaces(2, Decimal.ROUND_DOWN);
      const amount = Decimal.min(new Decimal(share), unfundedAmount);
      return { commitment, unfundedAmount, allocationPercentage, amount };
    })
    .filter(p => !p.unfundedAmount.isZero()); // Skip fully funded commitments

  // 2. Assign the penny residual to the largest eligible commitments (within their unfunded cap)
  let residual = targetTotal.minus(planned.reduce((sum, p) => sum.add(p.amount), new Decimal(0)));
  if (residual.gt(0)) {
    const byLargest = [...planned].sort((a, b) =>
      new Decimal(b.commitment.commitmentAmount || 0).cmp(new Decimal(a.commitment.commitmentAmount || 0)) ||
      b.unfundedAmount.cmp(a.unfundedAmount)
    );
    for (const p of byLargest) {
      if (residual.lte(0)) break;
      const headroom = p.unfundedAmount.minus(p.amount);
      if (headroom.lte(0)) continue;
      const add = Decimal.min(headroom, residual).toDecimalPlaces(2, Decimal.ROUND_DOWN);
      if (add.lte(0)) continue;
      p.amount = p.amount.add(add);
      residual = residual.minus(add);
    }
  }

  return { totalUnfunded, planned };
}
