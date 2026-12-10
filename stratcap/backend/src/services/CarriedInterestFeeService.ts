import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import FeeCalculation from '../models/FeeCalculation';
import Fund from '../models/Fund';
import { AppError } from '../middleware/errorHandler';
import { CashFlowInput, runScenario, Step } from './scenarioEngine';
import { fundCashFlows, fundTerms } from './fundWaterfall';
import { fundValueHeld } from './DashboardService';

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

const day = (date: Date) => date.toISOString().slice(0, 10);
const sum = (steps: Step[], pick: (step: Step) => Decimal) =>
  steps.reduce((total, step) => total.plus(pick(step)), new Decimal(0));

/**
 * Carried interest on the fee screens is the GP's share that the fund waterfall pays, from the same
 * engine, terms and cash flows (fundTerms + fundCashFlows + runScenario). The cash method is carry
 * earned on cash distributed. The accrual method adds the carry the GP would earn if the fund sold
 * everything at its recorded value on the date and distributed the proceeds.
 */
class CarriedInterestFeeService {
  /**
   * Carry the GP has earned on the fund's distributions up to the date, plus a proposed
   * distribution on that date when one is given.
   */
  async calculateCarriedInterest(params: CarriedInterestCalculationParams): Promise<CarriedInterestResult> {
    const { fundId, asOfDate, distributionAmount, useAccrualMethod = false } = params;
    if (useAccrualMethod) {
      if (distributionAmount && new Decimal(distributionAmount).gt(0)) {
        throw new AppError('Accrued carried interest is measured on the recorded portfolio value; leave the distribution amount out', 400);
      }
      return this.accruedAtValue(fundId, asOfDate);
    }
    return this.fromWaterfall(fundId, asOfDate, distributionAmount, 'to_date');
  }

  /**
   * Carry on one proposed distribution: the GP's share of that distribution alone, after the
   * fund's earlier distributions have returned capital and paid preferred return.
   */
  async calculateCarriedInterestOnDistribution(
    fundId: number,
    distributionAmount: string,
    distributionDate: Date
  ): Promise<CarriedInterestResult> {
    return this.fromWaterfall(fundId, distributionDate, distributionAmount, 'this_distribution');
  }

  private async fromWaterfall(
    fundId: number,
    asOfDate: Date,
    distributionAmount: string | undefined,
    scope: 'to_date' | 'this_distribution',
  ): Promise<CarriedInterestResult> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError(`Fund with ID ${fundId} not found`, 404);
    }
    const proposed = new Decimal(distributionAmount || 0);
    if (scope === 'this_distribution' && !proposed.gt(0)) {
      throw new AppError('A distribution amount above zero is required', 400);
    }

    const cashFlows: CashFlowInput[] = await fundCashFlows(fundId, { through: asOfDate });
    if (proposed.gt(0)) {
      cashFlows.push({ date: day(asOfDate), type: 'distribution', amount: proposed.toString() });
    }
    const result = runScenario(fundTerms(fund), cashFlows);
    const allSteps = result.periods.flatMap((period) => period.steps);
    const steps = scope === 'this_distribution'
      ? allSteps.filter((step) => step.cashFlow === cashFlows.length - 1)
      : allSteps;

    const tier = (name: Step['tier']) => steps.filter((step) => step.tier === name);
    const distributed = sum(steps, (step) => step.amount);
    const returnOfCapital = sum(tier('return_of_capital'), (step) => step.amount);
    const preferredReturn = sum(tier('preferred_return'), (step) => step.lp);
    const catchUp = sum(tier('catch_up'), (step) => step.gp);
    const carrySplit = sum(tier('carry_split'), (step) => step.gp);
    const carriedInterestAmount = catchUp.plus(carrySplit);
    // Profit is what was distributed beyond the capital it returned.
    const excessReturns = distributed.minus(returnOfCapital);
    const carriedInterestRate = new Decimal(fund.carriedInterestRate);
    const contributions = cashFlows.filter((flow) => flow.type === 'contribution');
    const distributions = cashFlows.filter((flow) => flow.type === 'distribution');

    const trail = {
      headline: scope === 'this_distribution'
        ? 'carried interest on this distribution = GP catch-up + GP share of the carry split, from the fund waterfall'
        : 'carried interest to date = GP catch-up + GP share of the carry split on every distribution, from the fund waterfall',
      inputs: {
        fund: {
          id: fundId,
          name: fund.name,
          preferredReturnRate: fund.preferredReturnRate,
          carriedInterestRate: fund.carriedInterestRate,
        },
        feeType: 'carried_interest',
        asOfDate: day(asOfDate),
        distributionAmount: proposed.gt(0) ? proposed.toString() : undefined,
        method: scope === 'this_distribution' ? 'distribution_triggered' : 'cash',
        waterfall: 'whole fund, simple preferred return, full GP catch-up (the fund waterfall)',
      },
      steps: [
        {
          label: 'Cash flows',
          formula: 'paid-in capital on approved or completed capital calls, and approved or completed distributions, through the date',
          result: `${contributions.length} contributions, ${distributions.length} distributions`,
          sources: cashFlows.map((flow) => ({ label: `${flow.type} on ${flow.date}`, amount: String(flow.amount), date: flow.date })),
        },
        { label: 'Distributed', formula: 'sum of the distributions in scope', result: distributed.toString() },
        { label: 'Return of capital', formula: 'paid to investors until their paid-in capital is back', result: returnOfCapital.toString() },
        { label: 'Preferred return', formula: 'paid to investors at the fund rate, simple, from each call date', result: preferredReturn.toString() },
        { label: 'GP catch-up', formula: 'paid to the GP until it holds its carry share of profit', result: catchUp.toString() },
        { label: 'GP carry split', formula: `GP share (${fund.carriedInterestRate}) of profit after catch-up`, result: carrySplit.toString() },
        { label: 'Carried interest', formula: 'GP catch-up + GP carry split', result: carriedInterestAmount.toString() },
      ],
    };

    const calculation = await FeeCalculation.create({
      fundId,
      periodStartDate: new Date(fund.createdAt),
      periodEndDate: asOfDate,
      calculationDate: new Date(),
      feeType: 'carried_interest',
      basis: 'distributions',
      basisAmount: distributed.toString(),
      feeRate: carriedInterestRate.toString(),
      grossFeeAmount: carriedInterestAmount.toString(),
      netFeeAmount: carriedInterestAmount.toString(),
      isAccrual: false,
      description: scope === 'this_distribution'
        ? `Carried interest on a distribution of ${proposed.toString()} on ${day(asOfDate)}`
        : `Carried interest to ${day(asOfDate)}`,
      calculationMethod: scope === 'this_distribution' ? 'distribution_triggered' : 'cash',
      metadata: {
        distributed: distributed.toString(),
        returnOfCapital: returnOfCapital.toString(),
        preferredReturn: preferredReturn.toString(),
        catchUp: catchUp.toString(),
        carrySplit: carrySplit.toString(),
        distributionAmount: proposed.toString(),
        trail,
      },
    } as any);

    const cents = (value: Decimal) => value.toDecimalPlaces(2);
    return {
      calculation,
      totalReturns: cents(distributed),
      preferredReturn: cents(preferredReturn),
      excessReturns: cents(excessReturns),
      carriedInterestAmount: cents(carriedInterestAmount),
      carriedInterestRate,
    };
  }

  /**
   * Accrued carry as a hypothetical liquidation: the fund waterfall is run once on the cash flows
   * to date and once more with everything the fund holds on the date (portfolio at recorded value
   * plus uninvested cash) distributed that day. What the GP gains between the two runs is accrued.
   */
  private async accruedAtValue(fundId: number, asOfDate: Date): Promise<CarriedInterestResult> {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError(`Fund with ID ${fundId} not found`, 404);
    }
    const asOf = day(asOfDate);
    const { flows, paidIn, distributed, held, cashLeft } = await fundValueHeld(fundId, asOf);
    // The dashboard's cash estimate does not know about fees. Management fees paid have left the fund, so they come off here.
    const feesPaid = new Decimal((await FeeCalculation.sum('netFeeAmount', {
      where: { fundId, feeType: 'management', status: 'paid', paidAt: { [Op.lte]: new Date(`${asOf}T23:59:59.999Z`) } },
    })) || 0);
    const cash = Decimal.max(cashLeft.minus(feesPaid), 0);
    const portfolioValue = new Decimal(held.unrealized);
    const liquidation = portfolioValue.plus(cash).toDecimalPlaces(2);

    const terms = fundTerms(fund);
    const gpCarry = (steps: Step[]) => sum(steps.filter((step) => step.tier === 'catch_up' || step.tier === 'carry_split'), (step) => step.gp);
    const actualSteps = runScenario(terms, flows).periods.flatMap((period) => period.steps);
    const liquidated: CashFlowInput[] = liquidation.gt(0)
      ? [...flows, { date: asOf, type: 'distribution', amount: liquidation.toFixed(2) }]
      : flows;
    const steps = runScenario(terms, liquidated).periods.flatMap((period) => period.steps);
    const tier = (name: Step['tier']) => steps.filter((step) => step.tier === name);

    const returnOfCapital = sum(tier('return_of_capital'), (step) => step.amount);
    const preferredReturn = sum(tier('preferred_return'), (step) => step.lp);
    const catchUp = sum(tier('catch_up'), (step) => step.gp);
    const carrySplit = sum(tier('carry_split'), (step) => step.gp);
    const carryAtLiquidation = gpCarry(steps);
    const carryDistributed = gpCarry(actualSteps);
    const accrued = carryAtLiquidation.minus(carryDistributed).toDecimalPlaces(2);
    const totalDistributed = distributed.plus(liquidation);

    const trail = {
      headline: 'accrued carried interest = GP carry if the fund were liquidated at its recorded value on the date − GP carry already distributed',
      inputs: {
        fund: { id: fundId, name: fund.name, preferredReturnRate: fund.preferredReturnRate, carriedInterestRate: fund.carriedInterestRate },
        feeType: 'carried_interest',
        asOfDate: asOf,
        method: 'accrual (hypothetical liquidation)',
        waterfall: 'whole fund, simple preferred return, full GP catch-up (the fund waterfall)',
      },
      steps: [
        {
          label: 'Cash flows',
          formula: 'paid-in capital on approved or completed capital calls, and approved or completed distributions, through the date',
          result: `${flows.filter((flow) => flow.type === 'contribution').length} contributions, ${flows.filter((flow) => flow.type === 'distribution').length} distributions`,
          sources: flows.map((flow) => ({ label: `${flow.type} on ${flow.date}`, amount: String(flow.amount), date: flow.date })),
        },
        {
          label: 'Portfolio at value',
          formula: 'recorded value of every investment still held on the date (its latest valuation, or cost until one is recorded)',
          result: portfolioValue.toFixed(2),
          sources: held.investments
            .filter((row) => new Decimal(row.unrealized).gt(0))
            .map((row) => ({ label: `Investment ${row.code} — ${row.name}`, amount: row.unrealized, date: asOf })),
        },
        {
          label: 'Uninvested cash (estimate)',
          formula: 'paid in + realized proceeds − cost of investments − distributed − management fees paid (not below zero)',
          result: cash.toFixed(2),
          sources: [
            { label: 'Paid in', amount: paidIn.toFixed(2) },
            { label: 'Realized proceeds', amount: held.realized },
            { label: 'Cost of investments', amount: held.cost },
            { label: 'Distributed', amount: distributed.toFixed(2) },
            { label: 'Management fees paid', amount: feesPaid.toFixed(2) },
          ],
        },
        { label: 'Hypothetical liquidation', formula: `portfolio at value + uninvested cash, distributed on ${asOf}`, result: liquidation.toFixed(2) },
        { label: 'Return of capital', formula: 'paid to investors until their paid-in capital is back (all distributions, with the liquidation)', result: returnOfCapital.toString() },
        { label: 'Preferred return', formula: 'paid to investors at the fund rate, simple, from each call date', result: preferredReturn.toString() },
        { label: 'GP catch-up', formula: 'paid to the GP until it holds its carry share of profit', result: catchUp.toString() },
        { label: 'GP carry split', formula: `GP share (${fund.carriedInterestRate}) of profit after catch-up`, result: carrySplit.toString() },
        { label: 'Carried interest at liquidation', formula: 'GP catch-up + GP carry split, with the liquidation', result: carryAtLiquidation.toString() },
        { label: 'Carried interest already distributed', formula: 'GP catch-up + GP carry split on the distributions made to date', result: carryDistributed.toString() },
        { label: 'Accrued carried interest', formula: 'carried interest at liquidation − carried interest already distributed', result: accrued.toFixed(2) },
      ],
    };

    const calculation = await FeeCalculation.create({
      fundId,
      periodStartDate: new Date(fund.createdAt),
      periodEndDate: asOfDate,
      calculationDate: new Date(),
      feeType: 'carried_interest',
      basis: 'nav',
      basisAmount: liquidation.toFixed(2),
      feeRate: fund.carriedInterestRate,
      grossFeeAmount: accrued.toFixed(2),
      netFeeAmount: accrued.toFixed(2),
      isAccrual: true,
      description: `Accrued carried interest at value on ${asOf}`,
      calculationMethod: 'hypothetical_liquidation',
      metadata: {
        portfolioValue: portfolioValue.toFixed(2),
        uninvestedCash: cash.toFixed(2),
        liquidationValue: liquidation.toFixed(2),
        returnOfCapital: returnOfCapital.toString(),
        preferredReturn: preferredReturn.toString(),
        catchUp: catchUp.toString(),
        carrySplit: carrySplit.toString(),
        carryAtLiquidation: carryAtLiquidation.toString(),
        carryDistributed: carryDistributed.toString(),
        trail,
      },
    } as any);

    const cents = (value: Decimal) => value.toDecimalPlaces(2);
    return {
      calculation,
      totalReturns: cents(totalDistributed),
      preferredReturn: cents(preferredReturn),
      excessReturns: cents(totalDistributed.minus(returnOfCapital)),
      carriedInterestAmount: accrued,
      carriedInterestRate: new Decimal(fund.carriedInterestRate),
    };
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