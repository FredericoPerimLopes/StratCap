import { Decimal } from 'decimal.js';
import { Op } from 'sequelize';
import Fund from '../../models/Fund';
import InvestorClass from '../../models/InvestorClass';
import Commitment from '../../models/Commitment';
import { AppError } from '../../middleware/errorHandler';

export interface CapacityContext {
  currency: string;
  /** Fund.settings.minimumCommitment, if the fund sets one. */
  fundMinimum: string | null;
  classMinimum: string | null;
  classMaximum: string | null;
  /** Fund hard cap; null when the fund has none. */
  hardCap: string | null;
  /** Sum of the fund's commitments that are not terminated. */
  committed: string;
  classes: Array<{ id: number; name: string; code: string; minCommitment: string | null; maxCommitment: string | null; isDefault: boolean }>;
}

const AMOUNT_RE = /^\d{1,18}(\.\d{1,2})?$/;

export function parseAmount(value: unknown): Decimal | null {
  const text = typeof value === 'number' ? String(value) : String(value ?? '').trim().replace(/,/g, '');
  if (!AMOUNT_RE.test(text)) return null;
  return new Decimal(text);
}

const fmt = (d: Decimal, currency: string) => `${currency} ${d.toFixed(2)}`;
const positive = (v: string | null | undefined): Decimal | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = new Decimal(v);
  return d.gt(0) ? d : null;
};

/** Minimum, maximum and remaining-capacity checks. Returns readable errors; empty means OK. */
export function checkCommitmentAmount(amountRaw: unknown, ctx: CapacityContext): string[] {
  const amount = parseAmount(amountRaw);
  if (!amount || amount.lte(0)) return ['Commitment amount must be a positive amount with at most two decimals'];
  const errors: string[] = [];
  const minimum = Decimal.max(positive(ctx.fundMinimum) || 0, positive(ctx.classMinimum) || 0);
  if (minimum.gt(0) && amount.lt(minimum)) {
    errors.push(`Commitment amount is below the minimum commitment of ${fmt(minimum, ctx.currency)}`);
  }
  const maximum = positive(ctx.classMaximum);
  if (maximum && amount.gt(maximum)) {
    errors.push(`Commitment amount exceeds the share class maximum of ${fmt(maximum, ctx.currency)}`);
  }
  const cap = positive(ctx.hardCap);
  if (cap) {
    const remaining = Decimal.max(cap.minus(new Decimal(ctx.committed || 0)), 0);
    if (amount.gt(remaining)) {
      errors.push(`Commitment amount exceeds the fund's remaining capacity of ${fmt(remaining, ctx.currency)}`);
    }
  }
  return errors;
}

/** Share class rules: required when the fund has several, defaulted when it has exactly one. */
export function resolveShareClass(requested: unknown, ctx: CapacityContext): { investorClassId: number | null; error?: string } {
  if (requested !== undefined && requested !== null && requested !== '') {
    const id = Number(requested);
    if (!ctx.classes.some((c) => c.id === id)) return { investorClassId: null, error: 'Share class does not belong to this fund' };
    return { investorClassId: id };
  }
  if (ctx.classes.length === 1) return { investorClassId: ctx.classes[0].id };
  if (ctx.classes.length > 1) return { investorClassId: null, error: 'Select a share class' };
  return { investorClassId: null };
}

export async function loadCapacityContext(fundId: number, investorClassId?: number | null): Promise<CapacityContext> {
  const fund = await Fund.findByPk(fundId);
  if (!fund) throw new AppError('Fund not found', 404);
  const [classes, committed] = await Promise.all([
    InvestorClass.findAll({ where: { fundId }, order: [['priority', 'ASC'], ['id', 'ASC']] }),
    Commitment.sum('commitmentAmount', { where: { fundId, status: { [Op.ne]: 'terminated' } } }),
  ]);
  const cls = investorClassId ? classes.find((c) => c.id === Number(investorClassId)) : undefined;
  const settings = ((fund as any).settings || {}) as Record<string, any>;
  return {
    currency: fund.currency || 'USD',
    fundMinimum: settings.minimumCommitment !== undefined && settings.minimumCommitment !== null ? String(settings.minimumCommitment) : null,
    classMinimum: cls?.minCommitment ?? null,
    classMaximum: cls?.maxCommitment ?? null,
    hardCap: (fund as any).hardCap ? String((fund as any).hardCap) : null,
    committed: committed ? new Decimal(committed as any).toFixed(2) : '0',
    classes: classes.map((c) => ({
      id: c.id,
      name: c.name,
      code: c.code,
      minCommitment: c.minCommitment ?? null,
      maxCommitment: c.maxCommitment ?? null,
      isDefault: Boolean(c.isDefault),
    })),
  };
}
