import { Response } from 'express';
import { Op } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import { AuthRequest } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import Investment from '../models/Investment';
import InvestmentValuation, { VALUATION_METHODS, ValuationMethod } from '../models/InvestmentValuation';
import Fund from '../models/Fund';
import { xirr, DatedCashFlow } from '../services/PerformanceAnalyticsService';

const INVESTMENT_TYPES = ['equity', 'debt', 'hybrid', 'other'] as const;
const INVESTMENT_STATUSES = ['active', 'partially_exited', 'fully_exited', 'written_off'] as const;
const UPDATABLE_FIELDS = [
  'name', 'code', 'investmentType', 'sector', 'subSector', 'geography', 'investmentDate',
  'initialCost', 'status', 'exitDate', 'holdingPeriod', 'description', 'notes', 'metadata',
] as const;

const parsePositiveInt = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

const parseMoney = (value: unknown, field: string, { allowNegative = false } = {}): Decimal => {
  if (value === undefined || value === null || value === '') {
    throw new AppError(`${field} is required`, 400);
  }
  let d: Decimal;
  try {
    d = new Decimal(value as any);
  } catch {
    throw new AppError(`${field} must be a number`, 400);
  }
  if (!d.isFinite()) throw new AppError(`${field} must be a finite number`, 400);
  if (!allowNegative && d.lt(0)) throw new AppError(`${field} cannot be negative`, 400);
  return d.toDecimalPlaces(2);
};

const parseDate = (value: unknown, field: string): Date => {
  const d = new Date(value as any);
  if (value === undefined || value === null || value === '' || isNaN(d.getTime())) {
    throw new AppError(`${field} must be a valid date`, 400);
  }
  return d;
};

const sendError = (res: Response, error: unknown, fallback: string): void => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({ success: false, message: error.message });
    return;
  }
  const name = (error as any)?.name;
  if (name === 'SequelizeUniqueConstraintError') {
    res.status(409).json({ success: false, message: 'An investment with this code already exists in the fund' });
    return;
  }
  if (name === 'SequelizeValidationError' || name === 'SequelizeDatabaseError' || name === 'SequelizeForeignKeyConstraintError') {
    res.status(400).json({ success: false, message: (error as Error).message });
    return;
  }
  res.status(500).json({ success: false, message: fallback });
};

/**
 * Derived marks for an investment: unrealized = fair value - remaining cost,
 * total = realized + fair value, multiple (MOIC) = total / initial cost.
 */
export const computeInvestmentMarks = (params: {
  initialCost: Decimal.Value;
  fairValue: Decimal.Value;
  realizedValue?: Decimal.Value;
  costBasis?: Decimal.Value;
}) => {
  const initialCost = new Decimal(params.initialCost || 0);
  const fairValue = new Decimal(params.fairValue || 0);
  const realized = new Decimal(params.realizedValue || 0);
  const costBasis = params.costBasis !== undefined ? new Decimal(params.costBasis || 0) : initialCost;
  const unrealized = fairValue.minus(costBasis);
  const total = realized.plus(fairValue);
  const multiple = initialCost.gt(0) ? total.div(initialCost) : new Decimal(0);
  return {
    currentValue: fairValue.toFixed(2),
    realizedValue: realized.toFixed(2),
    unrealizedValue: unrealized.toFixed(2),
    totalValue: total.toFixed(2),
    multiple: multiple.toDecimalPlaces(4).toFixed(4),
  };
};

/** Deal IRR: cost out at investment date, realized proceeds and current mark back at the valuation date. */
const computeDealIrr = (investmentDate: Date, initialCost: Decimal, realized: Decimal, fairValue: Decimal, asOf: Date): string | null => {
  const flows: DatedCashFlow[] = [{ date: investmentDate, amount: initialCost.neg() }];
  const back = realized.plus(fairValue);
  if (back.gt(0)) flows.push({ date: asOf, amount: back });
  if (asOf.getTime() - new Date(investmentDate).getTime() < 1000 * 60 * 60 * 24) return null;
  const rate = xirr(flows);
  return rate ? rate.toDecimalPlaces(4).toFixed(4) : null;
};

export class InvestmentController {
  /** GET / — list investments with optional fundId, status, investmentType and search filters. */
  getInvestments = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const where: any = {};
      if (req.query.fundId !== undefined && req.query.fundId !== '') {
        const fundId = parsePositiveInt(req.query.fundId);
        if (!fundId) throw new AppError('Invalid fundId', 400);
        where.fundId = fundId;
      }
      if (req.query.status) {
        if (!(INVESTMENT_STATUSES as readonly string[]).includes(String(req.query.status))) {
          throw new AppError(`Invalid status. Allowed: ${INVESTMENT_STATUSES.join(', ')}`, 400);
        }
        where.status = req.query.status;
      }
      if (req.query.investmentType) {
        if (!(INVESTMENT_TYPES as readonly string[]).includes(String(req.query.investmentType))) {
          throw new AppError(`Invalid investmentType. Allowed: ${INVESTMENT_TYPES.join(', ')}`, 400);
        }
        where.investmentType = req.query.investmentType;
      }
      if (req.query.search) {
        const term = `%${String(req.query.search)}%`;
        where[Op.or] = [
          { name: { [Op.iLike]: term } },
          { code: { [Op.iLike]: term } },
          { sector: { [Op.iLike]: term } },
        ];
      }

      const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
      const page = Math.max(Number(req.query.page) || 1, 1);
      const { rows, count } = await Investment.findAndCountAll({
        where,
        include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
        order: [['investmentDate', 'DESC'], ['id', 'DESC']],
        limit,
        offset: (page - 1) * limit,
        distinct: true,
      });

      res.json({
        success: true,
        data: rows,
        pagination: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
      });
    } catch (error) {
      sendError(res, error, 'Failed to fetch investments');
    }
  };

  /** GET /fund/:fundId — investments for one fund plus portfolio totals. */
  getInvestmentsByFund = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const fundId = parsePositiveInt(req.params.fundId);
      if (!fundId) throw new AppError('Invalid fundId', 400);
      const fund = await Fund.findByPk(fundId);
      if (!fund) throw new AppError('Fund not found', 404);

      const investments = await Investment.findAll({
        where: { fundId },
        order: [['investmentDate', 'ASC'], ['id', 'ASC']],
      });

      const totals = investments.reduce(
        (acc, inv) => ({
          cost: acc.cost.plus(new Decimal(inv.initialCost || 0)),
          currentValue: acc.currentValue.plus(new Decimal(inv.currentValue || 0)),
          realized: acc.realized.plus(new Decimal(inv.realizedValue || 0)),
          unrealized: acc.unrealized.plus(new Decimal(inv.unrealizedValue || 0)),
        }),
        { cost: new Decimal(0), currentValue: new Decimal(0), realized: new Decimal(0), unrealized: new Decimal(0) }
      );
      const totalValue = totals.realized.plus(totals.currentValue);

      res.json({
        success: true,
        data: investments,
        summary: {
          count: investments.length,
          totalCost: totals.cost.toFixed(2),
          totalCurrentValue: totals.currentValue.toFixed(2),
          totalRealized: totals.realized.toFixed(2),
          totalUnrealized: totals.unrealized.toFixed(2),
          totalValue: totalValue.toFixed(2),
          grossMultiple: totals.cost.gt(0) ? totalValue.div(totals.cost).toDecimalPlaces(4).toFixed(4) : '0.0000',
        },
      });
    } catch (error) {
      sendError(res, error, 'Failed to fetch fund investments');
    }
  };

  /** GET /:id — one investment with its valuation history (newest first). */
  getInvestment = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = parsePositiveInt(req.params.id);
      if (!id) throw new AppError('Invalid investment id', 400);
      const investment = await Investment.findByPk(id, {
        include: [
          { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'currency'] },
          { model: InvestmentValuation, as: 'valuations' },
        ],
        order: [[{ model: InvestmentValuation, as: 'valuations' }, 'valuationDate', 'DESC'], [{ model: InvestmentValuation, as: 'valuations' }, 'id', 'DESC']],
      });
      if (!investment) throw new AppError('Investment not found', 404);
      res.json({ success: true, data: investment });
    } catch (error) {
      sendError(res, error, 'Failed to fetch investment');
    }
  };

  /** POST / — create an investment; initial marks are computed from cost and current value. */
  createInvestment = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const body = req.body || {};
      const fundId = parsePositiveInt(body.fundId);
      if (!fundId) throw new AppError('fundId is required', 400);
      if (!body.name || !String(body.name).trim()) throw new AppError('name is required', 400);
      if (!body.code || !String(body.code).trim()) throw new AppError('code is required', 400);
      const investmentType = body.investmentType || 'equity';
      if (!(INVESTMENT_TYPES as readonly string[]).includes(investmentType)) {
        throw new AppError(`Invalid investmentType. Allowed: ${INVESTMENT_TYPES.join(', ')}`, 400);
      }
      if (body.status && !(INVESTMENT_STATUSES as readonly string[]).includes(body.status)) {
        throw new AppError(`Invalid status. Allowed: ${INVESTMENT_STATUSES.join(', ')}`, 400);
      }
      const investmentDate = parseDate(body.investmentDate, 'investmentDate');
      const initialCost = parseMoney(body.initialCost, 'initialCost');
      const currentValue = body.currentValue !== undefined && body.currentValue !== ''
        ? parseMoney(body.currentValue, 'currentValue')
        : initialCost;
      const realizedValue = body.realizedValue !== undefined && body.realizedValue !== ''
        ? parseMoney(body.realizedValue, 'realizedValue')
        : new Decimal(0);

      const fund = await Fund.findByPk(fundId);
      if (!fund) throw new AppError('Fund not found', 404);

      const marks = computeInvestmentMarks({ initialCost, fairValue: currentValue, realizedValue });
      const irr = computeDealIrr(investmentDate, initialCost, realizedValue, currentValue, new Date());

      const investment = await Investment.create({
        fundId,
        name: String(body.name).trim(),
        code: String(body.code).trim(),
        investmentType,
        sector: body.sector,
        subSector: body.subSector,
        geography: body.geography,
        investmentDate,
        initialCost: initialCost.toFixed(2),
        ...marks,
        irr: irr ?? undefined,
        status: body.status || 'active',
        exitDate: body.exitDate ? parseDate(body.exitDate, 'exitDate') : undefined,
        holdingPeriod: body.holdingPeriod,
        description: body.description,
        notes: body.notes,
        metadata: body.metadata || {},
      });

      res.status(201).json({ success: true, data: investment, message: 'Investment created successfully' });
    } catch (error) {
      sendError(res, error, 'Failed to create investment');
    }
  };

  /** PATCH /:id — update descriptive fields; cost changes re-derive the marks. */
  updateInvestment = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = parsePositiveInt(req.params.id);
      if (!id) throw new AppError('Invalid investment id', 400);
      const investment = await Investment.findByPk(id);
      if (!investment) throw new AppError('Investment not found', 404);

      const body = req.body || {};
      const updates: Record<string, any> = {};
      for (const field of UPDATABLE_FIELDS) {
        if (body[field] !== undefined) updates[field] = body[field];
      }
      if (updates.investmentType && !(INVESTMENT_TYPES as readonly string[]).includes(updates.investmentType)) {
        throw new AppError(`Invalid investmentType. Allowed: ${INVESTMENT_TYPES.join(', ')}`, 400);
      }
      if (updates.status && !(INVESTMENT_STATUSES as readonly string[]).includes(updates.status)) {
        throw new AppError(`Invalid status. Allowed: ${INVESTMENT_STATUSES.join(', ')}`, 400);
      }
      if (updates.investmentDate !== undefined) updates.investmentDate = parseDate(updates.investmentDate, 'investmentDate');
      if (updates.exitDate) updates.exitDate = parseDate(updates.exitDate, 'exitDate');
      if (updates.name !== undefined && !String(updates.name).trim()) throw new AppError('name cannot be empty', 400);
      if (updates.code !== undefined && !String(updates.code).trim()) throw new AppError('code cannot be empty', 400);

      const currentValue = body.currentValue !== undefined
        ? parseMoney(body.currentValue, 'currentValue')
        : new Decimal(investment.currentValue || 0);
      const realizedValue = body.realizedValue !== undefined
        ? parseMoney(body.realizedValue, 'realizedValue')
        : new Decimal(investment.realizedValue || 0);
      const initialCost = updates.initialCost !== undefined
        ? parseMoney(updates.initialCost, 'initialCost')
        : new Decimal(investment.initialCost || 0);

      if (updates.initialCost !== undefined || body.currentValue !== undefined || body.realizedValue !== undefined) {
        updates.initialCost = initialCost.toFixed(2);
        Object.assign(updates, computeInvestmentMarks({ initialCost, fairValue: currentValue, realizedValue }));
      }

      await investment.update(updates);
      res.json({ success: true, data: investment, message: 'Investment updated successfully' });
    } catch (error) {
      sendError(res, error, 'Failed to update investment');
    }
  };

  /** DELETE /:id — remove an investment and its valuation history. */
  deleteInvestment = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = parsePositiveInt(req.params.id);
      if (!id) throw new AppError('Invalid investment id', 400);
      const investment = await Investment.findByPk(id);
      if (!investment) throw new AppError('Investment not found', 404);

      await sequelize.transaction(async (t) => {
        await InvestmentValuation.destroy({ where: { investmentId: id }, transaction: t });
        await investment.destroy({ transaction: t });
      });
      res.json({ success: true, message: 'Investment deleted successfully' });
    } catch (error) {
      sendError(res, error, 'Failed to delete investment');
    }
  };

  /**
   * POST /:id/valuations — record a (quarterly) valuation and mark the investment to it.
   * unrealized = fairValue - costBasis, total = realized + fairValue, multiple = total / initialCost.
   */
  createValuation = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = parsePositiveInt(req.params.id);
      if (!id) throw new AppError('Invalid investment id', 400);
      const body = req.body || {};

      const valuationDate = parseDate(body.valuationDate, 'valuationDate');
      const fairValue = parseMoney(body.fairValue, 'fairValue');
      const valuationMethod: ValuationMethod = body.valuationMethod || 'market_comp';
      if (!VALUATION_METHODS.includes(valuationMethod)) {
        throw new AppError(`Invalid valuationMethod. Allowed: ${VALUATION_METHODS.join(', ')}`, 400);
      }

      const result = await sequelize.transaction(async (t) => {
        const investment = await Investment.findByPk(id, { transaction: t, lock: t.LOCK.UPDATE });
        if (!investment) throw new AppError('Investment not found', 404);

        const initialCost = new Decimal(investment.initialCost || 0);
        const costBasis = body.costBasis !== undefined && body.costBasis !== ''
          ? parseMoney(body.costBasis, 'costBasis')
          : initialCost;
        const realizedProceeds = body.realizedProceeds !== undefined && body.realizedProceeds !== ''
          ? parseMoney(body.realizedProceeds, 'realizedProceeds')
          : new Decimal(investment.realizedValue || 0);

        const marks = computeInvestmentMarks({ initialCost, fairValue, realizedValue: realizedProceeds, costBasis });

        let irr: string | null = null;
        if (body.irr !== undefined && body.irr !== null && body.irr !== '') {
          irr = parseMoney(body.irr, 'irr', { allowNegative: true }).toFixed(4);
        } else {
          irr = computeDealIrr(new Date(investment.investmentDate), initialCost, realizedProceeds, fairValue, valuationDate);
        }

        const valuation = await InvestmentValuation.create({
          investmentId: investment.id,
          fundId: investment.fundId,
          valuationDate,
          fairValue: fairValue.toFixed(2),
          costBasis: costBasis.toFixed(2),
          realizedProceeds: realizedProceeds.toFixed(2),
          unrealizedGainLoss: marks.unrealizedValue,
          valuationMethod,
          notes: body.notes,
          approvedBy: req.user?.id ?? null,
          metadata: body.metadata || {},
        }, { transaction: t });

        // Only the latest valuation marks the investment; a back-dated entry is history only.
        const latest = await InvestmentValuation.findOne({
          where: { investmentId: investment.id },
          order: [['valuationDate', 'DESC'], ['id', 'DESC']],
          transaction: t,
        });
        if (latest && latest.id === valuation.id) {
          await investment.update({
            ...marks,
            ...(irr !== null ? { irr } : {}),
          }, { transaction: t });
        }

        return { valuation, investment };
      });

      res.status(201).json({
        success: true,
        data: result,
        message: 'Valuation recorded successfully',
      });
    } catch (error) {
      sendError(res, error, 'Failed to record valuation');
    }
  };

  /** GET /:id/valuations — valuation history, newest first. */
  getValuations = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = parsePositiveInt(req.params.id);
      if (!id) throw new AppError('Invalid investment id', 400);
      const investment = await Investment.findByPk(id, { attributes: ['id'] });
      if (!investment) throw new AppError('Investment not found', 404);
      const valuations = await InvestmentValuation.findAll({
        where: { investmentId: id },
        order: [['valuationDate', 'DESC'], ['id', 'DESC']],
      });
      res.json({ success: true, data: valuations });
    } catch (error) {
      sendError(res, error, 'Failed to fetch valuations');
    }
  };
}

export default new InvestmentController();
