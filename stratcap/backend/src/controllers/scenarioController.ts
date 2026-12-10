import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import sequelize from '../db/database';
import Fund from '../models/Fund';
import WaterfallScenario from '../models/WaterfallScenario';
import { CashFlowInput, TermsInput, runScenario, toJson } from '../services/scenarioEngine';
import { fundCashFlows, fundTerms, normalizeAndValidateWaterfallTerms } from '../services/fundWaterfall';
import investorClassService from '../services/InvestorClassService';

// Replies with what `work` returns. A refusal from the engine (terms that cannot be run) is the caller's to fix: 400.
const reply = (work: (req: AuthRequest) => Promise<unknown>, status = 200) =>
  async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      res.status(status).json({ success: true, data: await work(req) });
    } catch (error) {
      res.status(error instanceof AppError ? error.statusCode : 400).json({
        success: false,
        message: error instanceof Error ? error.message : 'An error occurred',
      });
    }
  };

async function findFund(fundId: number): Promise<Fund> {
  const fund = await Fund.findByPk(fundId);
  if (!fund) throw new AppError('Fund not found', 404);
  return fund;
}

/** The fund as it stands: its own terms, and the capital calls and distributions that are approved or completed. */
async function baseCase(fund: Fund): Promise<{ terms: TermsInput; cashFlows: CashFlowInput[] }> {
  return { terms: fundTerms(fund), cashFlows: await fundCashFlows(fund.id) };
}

const run = (terms: TermsInput, cashFlows: CashFlowInput[]) => toJson(runScenario(terms, cashFlows)) as Record<string, unknown>;

// Lists compare scenarios side by side, so they leave out the period-by-period detail.
const summary = (terms: TermsInput, cashFlows: CashFlowInput[]) => {
  const result = run(terms, cashFlows);
  delete result.periods;
  return result;
};

async function findScenario(id: string): Promise<WaterfallScenario> {
  const scenario = await WaterfallScenario.findByPk(Number(id), {
    include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
  });
  if (!scenario) throw new AppError('Scenario not found', 404);
  return scenario;
}

export const scenarioController = {
  /** The base case and every saved scenario of a fund, each with its headline results. */
  list: reply(async (req) => {
    const fund = await findFund(Number(req.query.fundId));
    const base = await baseCase(fund);
    const scenarios = await WaterfallScenario.findAll({ where: { fundId: fund.id }, order: [['createdAt', 'ASC']] });
    return {
      fund: { id: fund.id, name: fund.name, code: fund.code },
      baseCase: { ...base, result: summary(base.terms, base.cashFlows) },
      scenarios: scenarios.map((scenario) => ({
        ...scenario.toJSON(),
        result: summary(scenario.terms, scenario.cashFlows),
      })),
    };
  }),

  /** Runs terms and cash flows without saving them. */
  run: reply(async (req) => run(req.body.terms, req.body.cashFlows)),

  get: reply(async (req) => {
    const scenario = await findScenario(req.params.id);
    return { ...scenario.toJSON(), result: run(scenario.terms, scenario.cashFlows) };
  }),

  create: reply(async (req) => {
    const { fundId, name, description, terms, cashFlows } = req.body;
    await findFund(fundId);
    const result = run(terms, cashFlows);
    const scenario = await WaterfallScenario.create({
      fundId, name, description, terms, cashFlows, createdBy: req.user?.id ?? null,
    });
    return { ...scenario.toJSON(), result };
  }, 201),

  update: reply(async (req) => {
    const scenario = await findScenario(req.params.id);
    const next = { terms: scenario.terms, cashFlows: scenario.cashFlows, ...req.body };
    const result = run(next.terms, next.cashFlows);
    await scenario.update(req.body);
    return { ...scenario.toJSON(), result };
  }),

  remove: reply(async (req) => {
    const scenario = await findScenario(req.params.id);
    await scenario.destroy();
    return { id: scenario.id };
  }),

  /** Adopts a saved scenario's waterfall terms onto its fund, syncing hurdle 1 rate and carry. */
  adopt: reply(async (req) => {
    return sequelize.transaction(async (transaction) => {
      const scenario = await WaterfallScenario.findByPk(Number(req.params.id), { transaction });
      if (!scenario) throw new AppError('Scenario not found', 404);

      const terms = normalizeAndValidateWaterfallTerms(scenario.terms);
      const fund = await Fund.findByPk(scenario.fundId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fund) throw new AppError('Fund not found', 404);

      const previousRates = {
        preferredReturnRate: fund.preferredReturnRate,
        carriedInterestRate: fund.carriedInterestRate,
      };
      const nextPref = String(terms.hurdles[0].rate);
      const nextCarry = String(terms.hurdles[0].carry);
      await fund.update(
        {
          waterfallTerms: terms,
          preferredReturnRate: nextPref,
          carriedInterestRate: nextCarry,
        },
        { transaction },
      );
      await investorClassService.syncMatchingClassRates(
        fund.id,
        previousRates,
        { preferredReturnRate: nextPref, carriedInterestRate: nextCarry },
        transaction,
      );

      return fund.toJSON();
    });
  }),
};
