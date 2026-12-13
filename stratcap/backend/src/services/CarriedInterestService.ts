import { Decimal } from 'decimal.js';
import { toDecimalRate } from './PreferredReturnService';

export { toDecimalRate };

interface CarriedInterestCalculation {
  carriedInterestEarned: Decimal;
  amountToDistribute: Decimal;
  lpAmount: Decimal;
  gpAmount: Decimal;
  calculations: Record<string, any>;
}

interface HurdleCalculation {
  hurdleAmount: Decimal;
  hurdleMet: boolean;
  excessAmount: Decimal;
  calculations: Record<string, any>;
}

export interface ClawbackInput {
  /** Capital contributed by LPs (paid-in capital). */
  totalContributions: Decimal.Value;
  /** Cumulative distributions to all partners (LP + GP), including carry already paid. */
  totalDistributions: Decimal.Value;
  /** Cumulative carried interest paid to the GP. */
  carriedInterestPaid: Decimal.Value;
  /** Carry rate, as a fraction (0.2) or percentage (20). */
  carriedInterestRate: Decimal.Value;
  /** Preferred return owed to LPs before carry (absolute amount). Takes precedence over the rate. */
  preferredReturnAmount?: Decimal.Value;
  /** Hurdle rate (fraction or percentage) used with yearsOutstanding when no amount is given. */
  preferredReturnRate?: Decimal.Value;
  yearsOutstanding?: Decimal.Value;
  compounding?: 'simple' | 'compound';
  /** Remaining NAV (unrealized value). Included in the hypothetical liquidation when includeUnrealized. */
  unrealizedValue?: Decimal.Value;
  includeUnrealized?: boolean;
  /** Carry held back in escrow. Defaults to carriedInterestPaid * escrowPercentage. */
  escrowBalance?: Decimal.Value;
  escrowPercentage?: Decimal.Value;
  /** GP clawback is commonly capped net of taxes paid on carry (fraction or percentage). */
  gpTaxRate?: Decimal.Value;
}

export interface ClawbackCalculation {
  clawbackRequired: Decimal;
  currentOverdistribution: Decimal;
  netCarriedInterest: Decimal;
  entitledCarriedInterest: Decimal;
  escrowBalance: Decimal;
  escrowApplied: Decimal;
  gpCashDue: Decimal;
  calculations: Record<string, any>;
}

class CarriedInterestService {
  /**
   * Calculate carried interest distribution
   */
  async calculateCarriedInterest(
    distributionAmount: Decimal,
    carriedInterestRate: Decimal,
    totalReturned: Decimal,
    totalContributions: Decimal,
    hurdleRate?: Decimal,
    previousCarriedPaid?: Decimal
  ): Promise<CarriedInterestCalculation> {
    try {
      const carryDecimal = toDecimalRate(carriedInterestRate);

      // Check if hurdle rate is met (if applicable): LPs must get capital back PLUS the hurdle
      let hurdleResult: HurdleCalculation | null = null;
      if (hurdleRate !== undefined && hurdleRate !== null) {
        hurdleResult = this.calculateHurdle(totalReturned, totalContributions, hurdleRate);
        if (!hurdleResult.hurdleMet) {
          return this.createZeroCarriedInterestResult(distributionAmount, hurdleResult);
        }
      }

      // Carry attributable to this distribution
      const carriedInterestEarned = distributionAmount.mul(carryDecimal);

      // Honor carry already paid: never pay more than cumulative carry owed on cumulative profit
      let gpAmount = carriedInterestEarned;
      let cumulativeCarryOwed: Decimal | null = null;
      let remainingCarryOwed: Decimal | null = null;
      if (previousCarriedPaid !== undefined && previousCarriedPaid !== null) {
        const cumulativeProfit = Decimal.max(0, totalReturned.minus(totalContributions));
        cumulativeCarryOwed = cumulativeProfit.mul(carryDecimal);
        remainingCarryOwed = Decimal.max(0, cumulativeCarryOwed.minus(previousCarriedPaid));
        gpAmount = Decimal.min(gpAmount, remainingCarryOwed);
      }
      gpAmount = Decimal.max(0, Decimal.min(gpAmount, distributionAmount));

      // Split between LP and GP
      const lpAmount = distributionAmount.minus(gpAmount);

      const calculations = {
        inputs: {
          distributionAmount: distributionAmount.toString(),
          carriedInterestRate: carriedInterestRate.toString(),
          totalReturned: totalReturned.toString(),
          totalContributions: totalContributions.toString(),
          hurdleRate: hurdleRate?.toString() || null,
          previousCarriedPaid: previousCarriedPaid?.toString() || '0',
        },
        hurdleCalculation: hurdleResult?.calculations || null,
        carriedInterestCalculation: {
          carryRateDecimal: carryDecimal.toString(),
          carriedInterestEarned: carriedInterestEarned.toString(),
          cumulativeCarryOwed: cumulativeCarryOwed?.toString() ?? null,
          remainingCarryOwed: remainingCarryOwed?.toString() ?? null,
          gpAmount: gpAmount.toString(),
          lpAmount: lpAmount.toString(),
          formula: 'gpAmount = min(distributionAmount * carryRate, cumulativeProfit * carryRate - previousCarriedPaid)',
        },
      };

      return {
        carriedInterestEarned: gpAmount,
        amountToDistribute: distributionAmount,
        lpAmount,
        gpAmount,
        calculations,
      };
    } catch (error) {
      throw new Error(`Carried interest calculation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Calculate hurdle requirement
   */
  private calculateHurdle(
    totalReturned: Decimal,
    totalContributions: Decimal,
    hurdleRate: Decimal
  ): HurdleCalculation {
    const hurdleDecimal = toDecimalRate(hurdleRate);
    // Total required = return of capital PLUS the hurdle return on that capital
    const hurdleAmount = totalContributions.plus(totalContributions.times(hurdleDecimal));
    const hurdleMet = totalReturned.gte(hurdleAmount);
    const excessAmount = totalReturned.minus(hurdleAmount);

    const calculations = {
      totalReturned: totalReturned.toString(),
      totalContributions: totalContributions.toString(),
      hurdleRate: hurdleRate.toString(),
      hurdleRateDecimal: hurdleDecimal.toString(),
      hurdleAmount: hurdleAmount.toString(),
      hurdleMet,
      excessAmount: excessAmount.toString(),
      formula: 'hurdleAmount = totalContributions + totalContributions * hurdleRate',
    };

    return {
      hurdleAmount,
      hurdleMet,
      excessAmount: excessAmount.gt(0) ? excessAmount : new Decimal(0),
      calculations,
    };
  }

  /**
   * Create zero carried interest result when hurdle not met
   */
  private createZeroCarriedInterestResult(
    distributionAmount: Decimal,
    hurdleResult: HurdleCalculation
  ): CarriedInterestCalculation {
    return {
      carriedInterestEarned: new Decimal(0),
      amountToDistribute: distributionAmount,
      lpAmount: distributionAmount,
      gpAmount: new Decimal(0),
      calculations: {
        hurdleCalculation: hurdleResult.calculations,
        carriedInterestCalculation: {
          carriedInterestEarned: '0',
          gpAmount: '0',
          lpAmount: distributionAmount.toString(),
          reason: 'Hurdle rate not met',
        },
      },
    };
  }

  /**
   * Calculate European waterfall carried interest
   */
  async calculateEuropeanCarriedInterest(
    totalFundProceeds: Decimal,
    totalContributions: Decimal,
    carriedInterestRate: Decimal,
    hurdleRate?: Decimal
  ): Promise<CarriedInterestCalculation> {
    // European waterfall: carried interest only on total profits at end
    const totalProfit = totalFundProceeds.minus(totalContributions);
    
    if (totalProfit.lte(0)) {
      return {
        carriedInterestEarned: new Decimal(0),
        amountToDistribute: new Decimal(0),
        lpAmount: new Decimal(0),
        gpAmount: new Decimal(0),
        calculations: {
          reason: 'No profits available for carried interest',
          totalProfit: totalProfit.toString(),
        },
      };
    }

    let carriedInterestBase = totalProfit;

    // Apply hurdle if specified
    if (hurdleRate) {
      const hurdleResult = this.calculateHurdle(totalFundProceeds, totalContributions, hurdleRate);
      if (!hurdleResult.hurdleMet) {
        return this.createZeroCarriedInterestResult(new Decimal(0), hurdleResult);
      }
      carriedInterestBase = hurdleResult.excessAmount;
    }

    const carriedInterestEarned = carriedInterestBase.mul(toDecimalRate(carriedInterestRate));
    const lpAmount = totalProfit.minus(carriedInterestEarned);

    const calculations = {
      methodology: 'European Waterfall',
      inputs: {
        totalFundProceeds: totalFundProceeds.toString(),
        totalContributions: totalContributions.toString(),
        carriedInterestRate: carriedInterestRate.toString(),
        hurdleRate: hurdleRate?.toString() || null,
      },
      calculations: {
        totalProfit: totalProfit.toString(),
        carriedInterestBase: carriedInterestBase.toString(),
        carriedInterestEarned: carriedInterestEarned.toString(),
        lpAmount: lpAmount.toString(),
        formula: 'carriedInterest = carriedInterestBase * carriedInterestRate',
      },
    };

    return {
      carriedInterestEarned,
      amountToDistribute: totalProfit,
      lpAmount,
      gpAmount: carriedInterestEarned,
      calculations,
    };
  }

  /**
   * Calculate American waterfall carried interest with catch-up
   */
  async calculateAmericanCarriedInterestWithCatchUp(
    distributionAmount: Decimal,
    carriedInterestRate: Decimal,
    cumulativeDistributions: Decimal,
    cumulativeCarriedPaid: Decimal,
    catchUpPercentage: Decimal = new Decimal(100)
  ): Promise<{
    carriedInterest: CarriedInterestCalculation;
    catchUpAmount: Decimal;
    calculations: Record<string, any>;
  }> {
    // Calculate target carried interest based on cumulative distributions
    const carryDecimal = toDecimalRate(carriedInterestRate);
    const targetCarriedInterest = cumulativeDistributions.mul(carryDecimal);
    
    // Calculate catch-up needed
    const catchUpNeeded = targetCarriedInterest.minus(cumulativeCarriedPaid);
    const catchUpAmount = Decimal.min(distributionAmount, catchUpNeeded.gt(0) ? catchUpNeeded : new Decimal(0));
    
    // Remaining amount after catch-up goes to normal split
    const remainingAmount = distributionAmount.minus(catchUpAmount);
    const normalCarriedInterest = remainingAmount.mul(carryDecimal);
    
    const totalGPAmount = catchUpAmount.plus(normalCarriedInterest);
    const totalLPAmount = distributionAmount.minus(totalGPAmount);

    const calculations = {
      methodology: 'American Waterfall with Catch-Up',
      inputs: {
        distributionAmount: distributionAmount.toString(),
        carriedInterestRate: carriedInterestRate.toString(),
        cumulativeDistributions: cumulativeDistributions.toString(),
        cumulativeCarriedPaid: cumulativeCarriedPaid.toString(),
        catchUpPercentage: catchUpPercentage.toString(),
      },
      calculations: {
        targetCarriedInterest: targetCarriedInterest.toString(),
        catchUpNeeded: catchUpNeeded.toString(),
        catchUpAmount: catchUpAmount.toString(),
        remainingAmount: remainingAmount.toString(),
        normalCarriedInterest: normalCarriedInterest.toString(),
        totalGPAmount: totalGPAmount.toString(),
        totalLPAmount: totalLPAmount.toString(),
      },
    };

    const carriedInterest: CarriedInterestCalculation = {
      carriedInterestEarned: totalGPAmount,
      amountToDistribute: distributionAmount,
      lpAmount: totalLPAmount,
      gpAmount: totalGPAmount,
      calculations,
    };

    return {
      carriedInterest,
      catchUpAmount,
      calculations,
    };
  }

  /**
   * GP clawback / escrow calculation on a whole-fund (hypothetical liquidation) basis.
   *
   * Carry the GP is entitled to = min(carry% * total profit, value left after LPs receive
   * contributed capital plus preferred return), i.e. a full catch-up European waterfall.
   * Clawback = carry paid in excess of that entitlement, optionally reduced for GP taxes,
   * satisfied first from escrow and then by GP cash.
   *
   * Accepts a ClawbackInput object, or the legacy positional form
   * (totalDistributions, totalContributions, totalCarriedInterestPaid, carriedInterestRate).
   */
  async calculateClawback(
    inputOrTotalDistributions: ClawbackInput | Decimal,
    totalContributions?: Decimal,
    totalCarriedInterestPaid?: Decimal,
    carriedInterestRate?: Decimal
  ): Promise<ClawbackCalculation> {
    const input: ClawbackInput = Decimal.isDecimal(inputOrTotalDistributions)
      ? {
          totalDistributions: inputOrTotalDistributions as Decimal,
          totalContributions: totalContributions ?? 0,
          carriedInterestPaid: totalCarriedInterestPaid ?? 0,
          carriedInterestRate: carriedInterestRate ?? 0,
        }
      : inputOrTotalDistributions as ClawbackInput;

    const dec = (v: Decimal.Value | undefined, field: string): Decimal => {
      if (v === undefined || v === null || v === '') return new Decimal(0);
      let d: Decimal;
      try {
        d = new Decimal(v);
      } catch {
        throw new Error(`${field} must be a number`);
      }
      if (!d.isFinite() || d.lt(0)) throw new Error(`${field} must be a non-negative number`);
      return d;
    };

    const contributions = dec(input.totalContributions, 'totalContributions');
    const distributions = dec(input.totalDistributions, 'totalDistributions');
    const carryPaid = dec(input.carriedInterestPaid, 'carriedInterestPaid');
    const carryRate = toDecimalRate(input.carriedInterestRate);
    const unrealized = input.includeUnrealized === false ? new Decimal(0) : dec(input.unrealizedValue, 'unrealizedValue');

    let preferredReturn: Decimal;
    if (input.preferredReturnAmount !== undefined && input.preferredReturnAmount !== null && input.preferredReturnAmount !== '') {
      preferredReturn = dec(input.preferredReturnAmount, 'preferredReturnAmount');
    } else if (input.preferredReturnRate !== undefined && input.yearsOutstanding !== undefined) {
      const rate = toDecimalRate(input.preferredReturnRate);
      const years = dec(input.yearsOutstanding, 'yearsOutstanding');
      preferredReturn = input.compounding === 'compound'
        ? contributions.mul(rate.plus(1).pow(years).minus(1))
        : contributions.mul(rate).mul(years);
    } else {
      preferredReturn = new Decimal(0);
    }

    // Hypothetical liquidation: everything distributed so far plus remaining NAV.
    const totalValue = distributions.plus(unrealized);
    const totalProfit = Decimal.max(0, totalValue.minus(contributions));
    const lpHurdle = contributions.plus(preferredReturn);
    const valueAboveHurdle = Decimal.max(0, totalValue.minus(lpHurdle));
    const entitledCarry = Decimal.min(totalProfit.mul(carryRate), valueAboveHurdle);

    const currentOverdistribution = carryPaid.minus(entitledCarry);
    const grossClawback = Decimal.max(0, currentOverdistribution);
    const taxRate = input.gpTaxRate !== undefined ? toDecimalRate(input.gpTaxRate) : new Decimal(0);
    const clawbackRequired = grossClawback.mul(new Decimal(1).minus(Decimal.min(taxRate, 1))).toDecimalPlaces(2);

    const escrowBalance = input.escrowBalance !== undefined && input.escrowBalance !== null && input.escrowBalance !== ''
      ? dec(input.escrowBalance, 'escrowBalance')
      : carryPaid.mul(toDecimalRate(input.escrowPercentage ?? 0));
    const escrowApplied = Decimal.min(escrowBalance, clawbackRequired);
    const gpCashDue = clawbackRequired.minus(escrowApplied);
    const netCarriedInterest = carryPaid.minus(clawbackRequired);

    return {
      clawbackRequired,
      currentOverdistribution,
      netCarriedInterest,
      entitledCarriedInterest: entitledCarry,
      escrowBalance,
      escrowApplied,
      gpCashDue,
      calculations: {
        inputs: {
          totalContributions: contributions.toString(),
          totalDistributions: distributions.toString(),
          carriedInterestPaid: carryPaid.toString(),
          carriedInterestRate: carryRate.toString(),
          preferredReturn: preferredReturn.toString(),
          unrealizedValue: unrealized.toString(),
          gpTaxRate: taxRate.toString(),
        },
        calculations: {
          totalValue: totalValue.toString(),
          totalProfit: totalProfit.toString(),
          lpHurdle: lpHurdle.toString(),
          valueAboveHurdle: valueAboveHurdle.toString(),
          entitledCarriedInterest: entitledCarry.toString(),
          currentOverdistribution: currentOverdistribution.toString(),
          grossClawback: grossClawback.toString(),
          clawbackRequired: clawbackRequired.toString(),
          escrowBalance: escrowBalance.toString(),
          escrowApplied: escrowApplied.toString(),
          gpCashDue: gpCashDue.toString(),
          netCarriedInterest: netCarriedInterest.toString(),
        },
        formulas: {
          totalValue: 'totalDistributions + unrealizedValue',
          entitledCarriedInterest: 'min(carryRate * max(0, totalValue - contributions), max(0, totalValue - (contributions + preferredReturn)))',
          clawbackRequired: 'max(0, carriedInterestPaid - entitledCarriedInterest) * (1 - gpTaxRate)',
          gpCashDue: 'clawbackRequired - min(escrowBalance, clawbackRequired)',
        },
      },
    };
  }

  /**
   * Calculate carried interest with performance hurdles
   */
  async calculateCarriedInterestWithHurdles(
    distributionAmount: Decimal,
    totalReturned: Decimal,
    totalContributions: Decimal,
    hurdleStructure: Array<{
      threshold: Decimal; // Multiple of money (e.g., 1.5x)
      carriedInterestRate: Decimal;
    }>
  ): Promise<CarriedInterestCalculation> {
    // Calculate current multiple
    const currentMultiple = totalContributions.gt(0) 
      ? totalReturned.div(totalContributions) 
      : new Decimal(0);

    // Find applicable hurdle rate
    let applicableRate = new Decimal(0);
    let applicableHurdle: any = null;

    for (const hurdle of hurdleStructure.sort((a, b) => a.threshold.cmp(b.threshold))) {
      if (currentMultiple.gte(hurdle.threshold)) {
        applicableRate = hurdle.carriedInterestRate;
        applicableHurdle = hurdle;
      }
    }

    if (applicableRate.isZero()) {
      return {
        carriedInterestEarned: new Decimal(0),
        amountToDistribute: distributionAmount,
        lpAmount: distributionAmount,
        gpAmount: new Decimal(0),
        calculations: {
          reason: 'No performance hurdle met',
          currentMultiple: currentMultiple.toString(),
          hurdleStructure: hurdleStructure.map(h => ({
            threshold: h.threshold.toString(),
            rate: h.carriedInterestRate.toString(),
          })),
        },
      };
    }

    const carriedInterestEarned = distributionAmount.mul(toDecimalRate(applicableRate));
    const lpAmount = distributionAmount.minus(carriedInterestEarned);

    const calculations = {
      inputs: {
        distributionAmount: distributionAmount.toString(),
        totalReturned: totalReturned.toString(),
        totalContributions: totalContributions.toString(),
      },
      hurdleAnalysis: {
        currentMultiple: currentMultiple.toString(),
        applicableHurdle: applicableHurdle ? {
          threshold: applicableHurdle.threshold.toString(),
          rate: applicableHurdle.carriedInterestRate.toString(),
        } : null,
        hurdleStructure: hurdleStructure.map(h => ({
          threshold: h.threshold.toString(),
          rate: h.carriedInterestRate.toString(),
          met: currentMultiple.gte(h.threshold),
        })),
      },
      carriedInterestCalculation: {
        applicableRate: applicableRate.toString(),
        carriedInterestEarned: carriedInterestEarned.toString(),
        lpAmount: lpAmount.toString(),
        gpAmount: carriedInterestEarned.toString(),
      },
    };

    return {
      carriedInterestEarned,
      amountToDistribute: distributionAmount,
      lpAmount,
      gpAmount: carriedInterestEarned,
      calculations,
    };
  }

  /**
   * Validate carried interest calculation inputs
   */
  validateInputs(
    distributionAmount: Decimal,
    carriedInterestRate: Decimal,
    totalReturned: Decimal,
    totalContributions: Decimal
  ): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    if (distributionAmount.lt(0)) {
      errors.push('Distribution amount cannot be negative');
    }

    if (carriedInterestRate.lt(0) || carriedInterestRate.gt(100)) {
      errors.push('Carried interest rate must be between 0% and 100%');
    }

    if (totalReturned.lt(0)) {
      errors.push('Total returned cannot be negative');
    }

    if (totalContributions.lt(0)) {
      errors.push('Total contributions cannot be negative');
    }

    return {
      isValid: errors.length === 0,
      errors,
    };
  }
}

export default CarriedInterestService;