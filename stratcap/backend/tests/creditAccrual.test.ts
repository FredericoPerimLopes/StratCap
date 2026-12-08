// Pure maths, no database. Run: npx jest --config '{"preset":"ts-jest","testEnvironment":"node"}' tests/creditAccrual
import { amendTerms, allocatePayment, computePosition, LedgerInput } from '../src/services/creditAccrual';

const base = (asOf: string): LedgerInput => ({
  terms: [{ date: '2026-01-15', commitment: '50000000', interestRate: '0.0655', commitmentFeeRate: '0.0025' }],
  draws: [{ date: '2026-09-01', amount: '10000000' }],
  payments: [],
  maturityDate: '2029-01-15',
  asOf,
});
const money = (p: ReturnType<typeof computePosition>) => ({
  outstanding: p.outstanding.toFixed(2),
  interestDue: p.interestDue.toFixed(2),
  feesDue: p.feesDue.toFixed(2),
});

describe('computePosition', () => {
  it('accrues interest from the funding date and commitment fee on the unused amount, actual/365', () => {
    // interest: 10,000,000 x 6.55% x 98 days. fee: 0.25% x (50M x 229 days + 40M x 98 days).
    expect(money(computePosition(base('2026-12-08')))).toEqual({ outstanding: '10000000.00', interestDue: '175863.01', feesDue: '105273.97' });
  });

  it('ignores draws and payments after the as-of date', () => {
    expect(money(computePosition(base('2026-08-31')))).toMatchObject({ outstanding: '0.00', interestDue: '0.00' });
  });

  it('leaves nothing due after a payment covers what had accrued, and reduces principal', () => {
    const input = base('2026-12-08');
    const split = allocatePayment(computePosition(input), '1000000');
    input.payments.push({ date: '2026-12-08', principal: split.principal.toFixed(2), interest: split.interest.toFixed(2), fees: split.fees.toFixed(2) });
    expect(money(computePosition(input))).toEqual({ outstanding: '9281136.98', interestDue: '0.00', feesDue: '0.00' });
  });

  it('applies a rate change only from its date', () => {
    const input = base('2026-12-08');
    input.terms.push({ date: '2026-11-01', commitment: '50000000', interestRate: '0.073', commitmentFeeRate: '0.0025' });
    // 61 days at 6.55% (109,465.75) + 37 days at 7.30% (74,000.00)
    expect(computePosition(input).interestDue.toFixed(2)).toBe('183465.75');
  });

  it('stops the commitment fee at maturity while interest keeps running', () => {
    const input = base('2026-12-08');
    input.maturityDate = '2026-09-01';
    expect(money(computePosition(input))).toMatchObject({ interestDue: '175863.01', feesDue: '78424.66' });
  });

  it('charges the utilization fee on the drawn amount', () => {
    const input = base('2026-12-08');
    input.terms = [{ date: '2026-01-15', commitment: '50000000', interestRate: '0', utilizationFeeRate: '0.001' }];
    expect(computePosition(input).feesDue.toFixed(2)).toBe('2684.93');
  });
});

describe('allocatePayment', () => {
  const position = computePosition(base('2026-12-08'));

  it('pays fees, then interest, then principal', () => {
    const split = allocatePayment(position, '1000000');
    expect([split.fees.toFixed(2), split.interest.toFixed(2), split.principal.toFixed(2)]).toEqual(['105273.97', '175863.01', '718863.02']);
  });

  it('covers only part of the fees when the payment is small', () => {
    const split = allocatePayment(position, '1000');
    expect([split.fees.toFixed(2), split.interest.toFixed(2), split.principal.toFixed(2)]).toEqual(['1000.00', '0.00', '0.00']);
  });

  it('accepts the exact payoff amount and refuses a cent more', () => {
    expect(allocatePayment(position, '10281136.98').principal.toFixed(2)).toBe('10000000.00');
    expect(() => allocatePayment(position, '10281136.99')).toThrow('exceeds the 10281136.98 owed');
  });
});

describe('amendTerms', () => {
  const close = { date: '2026-01-15', commitment: '50000000.00', interestRate: '0.0655', commitmentFeeRate: '0.0025', utilizationFeeRate: null };

  it('keeps the history when nothing that accrues has changed', () => {
    expect(amendTerms([close], { ...close, date: '2026-06-01' })).toEqual([close]);
  });

  it('adds the new terms from the day of the change', () => {
    const raised = { ...close, date: '2026-06-01', interestRate: '0.07' };
    expect(amendTerms([close], raised)).toEqual([close, raised]);
  });

  it('keeps one entry for several changes on one day', () => {
    const first = { ...close, date: '2026-06-01', interestRate: '0.07' };
    const second = { ...first, interestRate: '0.08' };
    expect(amendTerms([close, first], second)).toEqual([close, second]);
  });

  it('replaces the terms when the facility is not yet effective', () => {
    const early = { ...close, date: '2026-01-01', interestRate: '0.07' };
    expect(amendTerms([close], early)).toEqual([{ ...early, date: '2026-01-15' }]);
  });
});
