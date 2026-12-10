import { Decimal } from 'decimal.js';
import { Op, Transaction } from 'sequelize';
import sequelize from '../db/database';
import { Commitment, Fund, InvestorClass } from '../models';
import { AppError } from '../middleware/errorHandler';

export interface CreateInvestorClassInput {
  name: string;
  code: string;
  description?: string | null;
  managementFeeRate: string;
  carriedInterestRate: string;
  preferredReturnRate: string;
  catchUpRate?: string | null;
  minCommitment?: string | null;
  maxCommitment?: string | null;
  isDefault?: boolean;
  priority?: number;
  feeSchedule?: Record<string, any> | null;
  waterfallStructure?: Record<string, any> | null;
  settings?: Record<string, any>;
}

export interface UpdateInvestorClassInput {
  name?: string;
  code?: string;
  description?: string | null;
  managementFeeRate?: string;
  carriedInterestRate?: string;
  preferredReturnRate?: string;
  catchUpRate?: string | null;
  minCommitment?: string | null;
  maxCommitment?: string | null;
  isDefault?: boolean;
  priority?: number;
  feeSchedule?: Record<string, any> | null;
  waterfallStructure?: Record<string, any> | null;
  settings?: Record<string, any>;
}

const parseRate = (raw: string | number, label: string): Decimal => {
  const value = new Decimal(raw);
  if (!value.isFinite() || value.lt(0) || value.gt(1)) {
    throw new AppError(`${label} must be a fraction between 0 and 1`, 400);
  }
  return value;
};

const parseLimit = (raw: string | number, label: string): Decimal => {
  const value = new Decimal(raw);
  if (!value.isFinite() || value.lt(0)) {
    throw new AppError(`${label} must be zero or greater`, 400);
  }
  return value;
};

const validateTerms = (terms: {
  managementFeeRate: string;
  carriedInterestRate: string;
  preferredReturnRate: string;
  catchUpRate?: string | null;
  minCommitment?: string | null;
  maxCommitment?: string | null;
}) => {
  parseRate(terms.managementFeeRate, 'managementFeeRate');
  const carry = parseRate(terms.carriedInterestRate, 'carriedInterestRate');
  if (carry.gte(1)) {
    throw new AppError('carriedInterestRate must be less than 1', 400);
  }
  parseRate(terms.preferredReturnRate, 'preferredReturnRate');
  if (terms.catchUpRate !== undefined && terms.catchUpRate !== null && terms.catchUpRate !== '') {
    const catchUp = parseRate(terms.catchUpRate, 'catchUpRate');
    if (catchUp.gt(0) && catchUp.lte(carry)) {
      throw new AppError('catchUpRate must be above carriedInterestRate, or 0 for no catch-up', 400);
    }
  }
  const min =
    terms.minCommitment !== undefined && terms.minCommitment !== null && terms.minCommitment !== ''
      ? parseLimit(terms.minCommitment, 'minCommitment')
      : null;
  const max =
    terms.maxCommitment !== undefined && terms.maxCommitment !== null && terms.maxCommitment !== ''
      ? parseLimit(terms.maxCommitment, 'maxCommitment')
      : null;
  if (min && max && min.gt(max)) {
    throw new AppError('minCommitment cannot be greater than maxCommitment', 400);
  }
};

class InvestorClassService {
  async listForFund(fundId: number): Promise<Array<Record<string, any>>> {
    const classes = await InvestorClass.findAll({
      where: { fundId },
      order: [['priority', 'ASC'], ['id', 'ASC']],
    });
    if (classes.length === 0) return [];

    const counts = (await Commitment.findAll({
      attributes: [
        ['investor_class_id', 'investorClassId'],
        [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
      ],
      where: { fundId },
      group: ['investor_class_id'],
      raw: true,
    })) as unknown as Array<{ investorClassId: number; count: string }>;

    const byClass = new Map(counts.map((row) => [Number(row.investorClassId), Number(row.count)]));
    return classes.map((investorClass) => ({
      ...investorClass.toJSON(),
      commitmentCount: byClass.get(investorClass.id) ?? 0,
    }));
  }

  async create(fundId: number, input: CreateInvestorClassInput): Promise<Record<string, any>> {
    validateTerms(input);

    return sequelize.transaction(async (transaction) => {
      const fund = await Fund.findByPk(fundId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fund) {
        throw new AppError('Fund not found', 404);
      }

      const code = input.code.trim();
      const duplicate = await InvestorClass.findOne({ where: { fundId, code }, transaction });
      if (duplicate) {
        throw new AppError(`An investor class with code "${code}" already exists for this fund`, 409);
      }

      if (input.isDefault) {
        await InvestorClass.update(
          { isDefault: false },
          { where: { fundId, isDefault: true }, transaction },
        );
      }

      const created = await InvestorClass.create(
        {
          fundId,
          name: input.name.trim(),
          code,
          description: input.description ?? null,
          managementFeeRate: String(input.managementFeeRate),
          carriedInterestRate: String(input.carriedInterestRate),
          preferredReturnRate: String(input.preferredReturnRate),
          catchUpRate: input.catchUpRate !== undefined && input.catchUpRate !== '' ? input.catchUpRate : null,
          minCommitment: input.minCommitment !== undefined && input.minCommitment !== '' ? input.minCommitment : null,
          maxCommitment: input.maxCommitment !== undefined && input.maxCommitment !== '' ? input.maxCommitment : null,
          isDefault: Boolean(input.isDefault),
          priority: input.priority ?? 0,
          feeSchedule: input.feeSchedule ?? null,
          waterfallStructure: input.waterfallStructure ?? null,
          settings: input.settings ?? {},
        },
        { transaction },
      );

      return { ...created.toJSON(), commitmentCount: 0 };
    });
  }

  async update(id: number, changes: UpdateInvestorClassInput): Promise<Record<string, any>> {
    return sequelize.transaction(async (transaction) => {
      const found = await InvestorClass.findByPk(id, { transaction });
      if (!found) {
        throw new AppError('Investor class not found', 404);
      }
      await Fund.findByPk(found.fundId, { transaction, lock: transaction.LOCK.UPDATE });
      const investorClass = (await InvestorClass.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE })) as InvestorClass;

      const nextCode = changes.code !== undefined ? changes.code.trim() : investorClass.code;
      if (nextCode !== investorClass.code) {
        const duplicate = await InvestorClass.findOne({
          where: { fundId: investorClass.fundId, code: nextCode, id: { [Op.ne]: id } },
          transaction,
        });
        if (duplicate) {
          throw new AppError(`An investor class with code "${nextCode}" already exists for this fund`, 409);
        }
      }

      const effective = {
        managementFeeRate: changes.managementFeeRate ?? investorClass.managementFeeRate,
        carriedInterestRate: changes.carriedInterestRate ?? investorClass.carriedInterestRate,
        preferredReturnRate: changes.preferredReturnRate ?? investorClass.preferredReturnRate,
        catchUpRate: changes.catchUpRate !== undefined ? changes.catchUpRate : investorClass.catchUpRate,
        minCommitment: changes.minCommitment !== undefined ? changes.minCommitment : investorClass.minCommitment,
        maxCommitment: changes.maxCommitment !== undefined ? changes.maxCommitment : investorClass.maxCommitment,
      };
      validateTerms(effective);

      if (changes.isDefault === true && !investorClass.isDefault) {
        await InvestorClass.update(
          { isDefault: false },
          { where: { fundId: investorClass.fundId, isDefault: true, id: { [Op.ne]: id } }, transaction },
        );
      }

      const patch: Record<string, unknown> = {};
      if (changes.name !== undefined) patch.name = changes.name.trim();
      if (changes.code !== undefined) patch.code = nextCode;
      if (changes.description !== undefined) patch.description = changes.description;
      if (changes.managementFeeRate !== undefined) patch.managementFeeRate = String(changes.managementFeeRate);
      if (changes.carriedInterestRate !== undefined) patch.carriedInterestRate = String(changes.carriedInterestRate);
      if (changes.preferredReturnRate !== undefined) patch.preferredReturnRate = String(changes.preferredReturnRate);
      if (changes.catchUpRate !== undefined) patch.catchUpRate = changes.catchUpRate === '' ? null : changes.catchUpRate;
      if (changes.minCommitment !== undefined) patch.minCommitment = changes.minCommitment === '' ? null : changes.minCommitment;
      if (changes.maxCommitment !== undefined) patch.maxCommitment = changes.maxCommitment === '' ? null : changes.maxCommitment;
      if (changes.isDefault !== undefined) patch.isDefault = changes.isDefault;
      if (changes.priority !== undefined) patch.priority = changes.priority;
      if (changes.feeSchedule !== undefined) patch.feeSchedule = changes.feeSchedule;
      if (changes.waterfallStructure !== undefined) patch.waterfallStructure = changes.waterfallStructure;
      if (changes.settings !== undefined) patch.settings = changes.settings;

      await investorClass.update(patch, { transaction });
      const commitmentCount = await Commitment.count({ where: { investorClassId: id }, transaction });
      return { ...investorClass.toJSON(), commitmentCount };
    });
  }

  async remove(id: number): Promise<{ id: number }> {
    return sequelize.transaction(async (transaction) => {
      const investorClass = await InvestorClass.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!investorClass) {
        throw new AppError('Investor class not found', 404);
      }

      const count = await Commitment.count({ where: { investorClassId: id }, transaction });
      if (count > 0) {
        throw new AppError(
          `Cannot delete investor class "${investorClass.name}": ${count} commitment${count === 1 ? '' : 's'} reference it`,
          409,
        );
      }

      await investorClass.destroy({ transaction });
      return { id };
    });
  }

  /**
   * When a fund's own rates change, any class whose rate matched the fund's previous rate was
   * following the fund default (not overriding it) and moves with the fund. Classes with custom
   * rates different from the old fund rate are left untouched.
   */
  async syncMatchingClassRates(
    fundId: number,
    previous: { managementFeeRate?: string; carriedInterestRate?: string; preferredReturnRate?: string },
    next: { managementFeeRate?: string; carriedInterestRate?: string; preferredReturnRate?: string },
    transaction?: Transaction,
  ): Promise<void> {
    const fields: Array<'managementFeeRate' | 'carriedInterestRate' | 'preferredReturnRate'> = [
      'managementFeeRate',
      'carriedInterestRate',
      'preferredReturnRate',
    ];
    const changed = fields.filter(
      (field) =>
        previous[field] !== undefined &&
        next[field] !== undefined &&
        !new Decimal(previous[field]!).equals(next[field]!),
    );
    if (changed.length === 0) return;

    const classes = await InvestorClass.findAll({ where: { fundId }, transaction });
    for (const investorClass of classes) {
      const patch: Record<string, string> = {};
      for (const field of changed) {
        if (new Decimal(investorClass[field]).equals(previous[field]!)) {
          patch[field] = String(next[field]!);
        }
      }
      if (Object.keys(patch).length > 0) {
        await investorClass.update(patch, { transaction });
      }
    }
  }
}

export default new InvestorClassService();
