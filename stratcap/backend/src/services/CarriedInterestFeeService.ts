import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import FeeCalculation from '../models/FeeCalculation';
import Fund from '../models/Fund';
import Investment from '../models/Investment';
import CapitalActivity from '../models/CapitalActivity';

interface CarriedInterestCalculationParams {
  fundId: number;
  asOfDate: Date;
  distributionAmount?: string;
  useAccrualMethod?: boolean;
}

interface CarriedInterestResult {
  calculation: FeeCalculation;
  totalReturns: Decimal;
  preferredReturn: Decimal;
  excessReturns: Decimal;
  carriedInterestAmount: Decimal;
  carriedInterestRate: Decimal;
}

interface InvestmentPerformance {
  investment: Investment;
  totalInvested: Decimal;
  totalRealized: Decimal;
  unrealizedValue: Decimal;
  totalReturn: Decimal;
  returnMultiple: Decimal;
  irr: Decimal;
}

class CarriedInterestFeeService {
  /**
   * Calculate carried interest fee
   */
  async calculateCarriedInterest(params: CarriedInterestCalculationParams): Promise<CarriedInterestResult> {
    const { fundId, asOfDate, distributionAmount, useAccrualMethod = false } = params;

    // Get fund information
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new Error(`Fund with ID ${fundId} not found`);
    }

    // Calculate fund performance
    const fundPerformance = await this.calculateFundPerformance(fundId, asOfDate);

    // Calculate preferred return
    const preferred = await this.calculatePreferredReturn(fundId, asOfDate);
    const preferredReturn = preferred.amount;

    // Calculate excess returns
    const excessReturns = fundPerformance.totalReturn.minus(preferredReturn);

    // Calculate carried interest
    const carriedInterestRate = new Decimal(fund.carriedInterestRate);
    const carriedInterestAmount = excessReturns.isPositive()
      ? excessReturns.times(carriedInterestRate)
      : new Decimal(0);

    // The working: every number this calculation rests on, with its formula and sources.
    const trail = {
      headline: 'carried interest = (total returns − preferred return) × carried interest rate',
      inputs: {
        fund: { id: fundId, name: fund.name, carriedInterestRate: fund.carriedInterestRate },
        feeType: 'carried_interest',
        asOfDate: asOfDate.toISOString().split('T')[0],
        method: useAccrualMethod ? 'accrual' : 'cash',
      },
      steps: [
        {
          label: 'Total returns',
          formula: 'realized value + unrealized value of the fund\'s investments',
          result: fundPerformance.totalReturn.toString(),
          sources: fundPerformance.investments.map((p) => ({
            label: `Investment ${p.investment.id} — ${p.investment.name}`,
            amount: p.totalReturn.toString(),
          })),
        },
        {
          label: 'Preferred return',
          formula: 'per approved capital call: amount × preferred return rate × days / 365',
          result: preferredReturn.toString(),
          sources: preferred.items.map((item) => ({
            label: `${item.label} — ${item.amount} × ${fund.preferredReturnRate} × ${item.days}/365`,
            amount: item.accrual,
            date: item.date,
          })),
        },
        {
          label: 'Excess returns',
          formula: 'total returns − preferred return',
          result: excessReturns.toString(),
        },
        {
          label: 'Carried interest',
          formula: 'excess returns × carried interest rate (only when positive)',
          result: carriedInterestAmount.toString(),
        },
      ],
    };

    // Create fee calculation record
    const calculation = await FeeCalculation.create({
      fundId,
      periodStartDate: new Date(fund.createdAt), // Fund inception
      periodEndDate: asOfDate,
      calculationDate: new Date(),
      feeType: 'carried_interest',
      basis: 'distributions',
      basisAmount: fundPerformance.totalReturn.toString(),
      feeRate: carriedInterestRate.toString(),
      grossFeeAmount: carriedInterestAmount.toString(),
      netFeeAmount: carriedInterestAmount.toString(),
      isAccrual: useAccrualMethod,
      description: `Carried interest calculation as of ${asOfDate.toISOString().split('T')[0]}`,
      calculationMethod: useAccrualMethod ? 'accrual' : 'cash',
      metadata: {
        totalReturns: fundPerformance.totalReturn.toString(),
        preferredReturn: preferredReturn.toString(),
        excessReturns: excessReturns.toString(),
        distributionAmount: distributionAmount || '0',
        returnMultiple: fundPerformance.returnMultiple.toString(),
        investmentCount: fundPerformance.investments.length,
        trail,
      },
    });

    return {
      calculation,
      totalReturns: fundPerformance.totalReturn,
      preferredReturn,
      excessReturns,
      carriedInterestAmount,
      carriedInterestRate,
    };
  }

  /**
   * Calculate carried interest on distribution
   */
  async calculateCarriedInterestOnDistribution(
    fundId: number,
    distributionAmount: string,
    distributionDate: Date
  ): Promise<CarriedInterestResult> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new Error(`Fund with ID ${fundId} not found`);
    }

    // Get current fund performance
    const fundPerformance = await this.calculateFundPerformance(fundId, distributionDate);

    // Add the distribution to total returns
    const distributionDecimal = new Decimal(distributionAmount);
    const totalReturnsWithDistribution = fundPerformance.totalReturn.plus(distributionDecimal);

    // Calculate preferred return
    const preferred = await this.calculatePreferredReturn(fundId, distributionDate);
    const preferredReturn = preferred.amount;

    // Calculate excess returns
    const excessReturns = totalReturnsWithDistribution.minus(preferredReturn);

    // Calculate carried interest
    const carriedInterestRate = new Decimal(fund.carriedInterestRate);
    const carriedInterestAmount = excessReturns.isPositive()
      ? excessReturns.times(carriedInterestRate)
      : new Decimal(0);

    const trail = {
      headline: 'carried interest on distribution = (total returns + distribution − preferred return) × carried interest rate',
      inputs: {
        fund: { id: fundId, name: fund.name, carriedInterestRate: fund.carriedInterestRate },
        feeType: 'carried_interest',
        asOfDate: distributionDate.toISOString().split('T')[0],
        distributionAmount,
        method: 'distribution_triggered',
      },
      steps: [
        {
          label: 'Total returns before this distribution',
          formula: 'realized value + unrealized value of the fund\'s investments',
          result: fundPerformance.totalReturn.toString(),
          sources: fundPerformance.investments.map((p) => ({
            label: `Investment ${p.investment.id} — ${p.investment.name}`,
            amount: p.totalReturn.toString(),
          })),
        },
        {
          label: 'Total returns with this distribution',
          formula: 'total returns + distribution amount',
          result: totalReturnsWithDistribution.toString(),
        },
        {
          label: 'Preferred return',
          formula: 'per approved capital call: amount × preferred return rate × days / 365',
          result: preferredReturn.toString(),
          sources: preferred.items.map((item) => ({
            label: `${item.label} — ${item.amount} × ${fund.preferredReturnRate} × ${item.days}/365`,
            amount: item.accrual,
            date: item.date,
          })),
        },
        {
          label: 'Excess returns',
          formula: 'total returns with distribution − preferred return',
          result: excessReturns.toString(),
        },
        {
          label: 'Carried interest',
          formula: 'excess returns × carried interest rate (only when positive)',
          result: carriedInterestAmount.toString(),
        },
      ],
    };

    // Create fee calculation record
    const calculation = await FeeCalculation.create({
      fundId,
      periodStartDate: new Date(fund.createdAt),
      periodEndDate: distributionDate,
      calculationDate: new Date(),
      feeType: 'carried_interest',
      basis: 'distributions',
      basisAmount: totalReturnsWithDistribution.toString(),
      feeRate: carriedInterestRate.toString(),
      grossFeeAmount: carriedInterestAmount.toString(),
      netFeeAmount: carriedInterestAmount.toString(),
      isAccrual: false,
      description: `Carried interest on distribution of ${distributionAmount}`,
      calculationMethod: 'distribution_triggered',
      metadata: {
        distributionAmount: distributionAmount,
        totalReturnsWithDistribution: totalReturnsWithDistribution.toString(),
        preferredReturn: preferredReturn.toString(),
        excessReturns: excessReturns.toString(),
        trail,
      },
    });

    return {
      calculation,
      totalReturns: totalReturnsWithDistribution,
      preferredReturn,
      excessReturns,
      carriedInterestAmount,
      carriedInterestRate,
    };
  }

  /**
   * Calculate fund performance metrics
   */
  private async calculateFundPerformance(fundId: number, asOfDate: Date): Promise<{
    totalInvested: Decimal;
    totalRealized: Decimal;
    unrealizedValue: Decimal;
    totalReturn: Decimal;
    returnMultiple: Decimal;
    investments: InvestmentPerformance[];
  }> {
    const investments = await Investment.findAll({
      where: {
        fundId,
        investmentDate: { [Op.lte]: asOfDate },
      },
    });

    let totalInvested = new Decimal(0);
    let totalRealized = new Decimal(0);
    let unrealizedValue = new Decimal(0);
    const investmentPerformances: InvestmentPerformance[] = [];

    for (const investment of investments) {
      const performance = await this.calculateInvestmentPerformance(investment, asOfDate);
      investmentPerformances.push(performance);
      
      totalInvested = totalInvested.plus(performance.totalInvested);
      totalRealized = totalRealized.plus(performance.totalRealized);
      unrealizedValue = unrealizedValue.plus(performance.unrealizedValue);
    }

    const totalReturn = totalRealized.plus(unrealizedValue);
    const returnMultiple = totalInvested.isZero() ? new Decimal(0) : totalReturn.dividedBy(totalInvested);

    return {
      totalInvested,
      totalRealized,
      unrealizedValue,
      totalReturn,
      returnMultiple,
      investments: investmentPerformances,
    };
  }

  /**
   * Calculate individual investment performance
   */
  private async calculateInvestmentPerformance(
    investment: Investment,
    asOfDate: Date
  ): Promise<InvestmentPerformance> {
    // Capital activities belong to the fund, not to individual investments,
    // so performance comes from the investment's own financial columns.
    const totalInvested = new Decimal(investment.initialCost || '0');
    const totalRealized = new Decimal(investment.realizedValue || '0');
    const unrealizedValue = new Decimal(investment.unrealizedValue || '0');

    const totalReturn = totalRealized.plus(unrealizedValue);
    const returnMultiple = totalInvested.isZero() ? new Decimal(0) : totalReturn.dividedBy(totalInvested);

    // Simple annualized IRR: one outflow at the investment date, one inflow at the as-of date.
    const irr = this.calculateSimpleIRR(investment, totalReturn, asOfDate);

    return {
      investment,
      totalInvested,
      totalRealized,
      unrealizedValue,
      totalReturn,
      returnMultiple,
      irr,
    };
  }

  /**
   * Calculate preferred return for the fund, with the per-call working
   */
  private async calculatePreferredReturn(fundId: number, asOfDate: Date): Promise<{
    amount: Decimal;
    items: Array<{ label: string; amount: string; date: string; days: number; accrual: string }>;
  }> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new Error(`Fund with ID ${fundId} not found`);
    }

    // Get all capital calls (investor contributions). Only calls that were
    // approved or completed are money in; drafts accrue nothing.
    const capitalCalls = await CapitalActivity.findAll({
      where: {
        fundId,
        eventType: ['capital_call'],
        eventDate: { [Op.lte]: asOfDate },
        status: { [Op.in]: ['approved', 'completed'] },
      },
      order: [['eventDate', 'ASC']],
    });

    const preferredReturnRate = new Decimal(fund.preferredReturnRate);
    let preferredReturn = new Decimal(0);
    const items: Array<{ label: string; amount: string; date: string; days: number; accrual: string }> = [];

    for (const capitalCall of capitalCalls) {
      const capitalAmount = new Decimal(capitalCall.totalAmount);
      const daysInvested = this.calculateDaysBetween(capitalCall.eventDate, asOfDate);
      const yearlyReturn = capitalAmount.times(preferredReturnRate);
      const periodReturn = yearlyReturn.times(daysInvested).dividedBy(365);

      preferredReturn = preferredReturn.plus(periodReturn);
      items.push({
        label: `Capital call ${capitalCall.eventNumber} (${capitalCall.status})`,
        amount: capitalAmount.toString(),
        date: capitalCall.eventDate.toISOString().split('T')[0],
        days: daysInvested,
        accrual: periodReturn.toString(),
      });
    }

    return { amount: preferredReturn, items };
  }

  /**
   * Simple annualized IRR: (totalReturn / invested)^(365/days) - 1
   */
  private calculateSimpleIRR(
    investment: Investment,
    totalReturn: Decimal,
    asOfDate: Date
  ): Decimal {
    const invested = new Decimal(investment.initialCost || '0');
    if (invested.lte(0) || totalReturn.lte(0)) {
      return new Decimal(0);
    }

    const days = this.calculateDaysBetween(investment.investmentDate, asOfDate);
    if (days <= 0) {
      return new Decimal(0);
    }

    const years = new Decimal(days).dividedBy(365);
    const returnMultiple = totalReturn.dividedBy(invested);
    const irr = returnMultiple.pow(new Decimal(1).dividedBy(years)).minus(1);

    return irr.isFinite() ? irr : new Decimal(0);
  }

  /**
   * Calculate days between two dates
   */
  private calculateDaysBetween(startDate: Date, endDate: Date): number {
    const timeDiff = endDate.getTime() - startDate.getTime();
    return Math.max(0, Math.floor(timeDiff / (1000 * 3600 * 24)));
  }

  /**
   * Get historical carried interest calculations
   */
  async getCarriedInterestHistory(
    fundId: number,
    startDate?: Date,
    endDate?: Date
  ): Promise<FeeCalculation[]> {
    const whereClause: any = {
      fundId,
      feeType: 'carried_interest',
    };

    if (startDate || endDate) {
      whereClause.calculationDate = {};
      if (startDate) whereClause.calculationDate[Op.gte] = startDate;
      if (endDate) whereClause.calculationDate[Op.lte] = endDate;
    }

    return await FeeCalculation.findAll({
      where: whereClause,
      order: [['calculation_date', 'DESC']],
    });
  }

  /**
   * Calculate carried interest catch-up
   */
  async calculateCatchUp(
    fundId: number,
    totalDistributions: string,
    asOfDate: Date
  ): Promise<{
    catchUpAmount: Decimal;
    carriedInterestAmount: Decimal;
    totalCarried: Decimal;
  }> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new Error(`Fund with ID ${fundId} not found`);
    }

    const distributions = new Decimal(totalDistributions);
    const carriedInterestRate = new Decimal(fund.carriedInterestRate);
    const preferredReturn = (await this.calculatePreferredReturn(fundId, asOfDate)).amount;

    // After preferred return, GP gets catch-up until reaching carried interest percentage
    const excessOverPreferred = distributions.minus(preferredReturn);
    
    if (excessOverPreferred.isPositive()) {
      // Calculate catch-up amount to bring GP to carried interest percentage of total distributions
      const targetCarriedInterest = distributions.times(carriedInterestRate);
      const catchUpAmount = targetCarriedInterest.minus(excessOverPreferred.times(carriedInterestRate));
      
      // Ensure catch-up doesn't exceed available excess
      const actualCatchUp = Decimal.min(catchUpAmount, excessOverPreferred);
      const carriedInterestAmount = excessOverPreferred.minus(actualCatchUp).times(carriedInterestRate);
      
      return {
        catchUpAmount: actualCatchUp,
        carriedInterestAmount,
        totalCarried: actualCatchUp.plus(carriedInterestAmount),
      };
    }

    return {
      catchUpAmount: new Decimal(0),
      carriedInterestAmount: new Decimal(0),
      totalCarried: new Decimal(0),
    };
  }

  /**
   * Post carried interest calculation
   */
  async postCarriedInterestCalculation(calculationId: number): Promise<FeeCalculation> {
    const calculation = await FeeCalculation.findByPk(calculationId);
    if (!calculation) {
      throw new Error('Carried interest calculation not found');
    }

    if (calculation.status !== 'calculated') {
      throw new Error('Carried interest calculation has already been posted');
    }

    await calculation.update({ status: 'posted' });
    return calculation;
  }
}

export default CarriedInterestFeeService;