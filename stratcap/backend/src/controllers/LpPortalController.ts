import { Request, Response, NextFunction } from 'express';
import { Op } from 'sequelize';
import { Decimal } from 'decimal.js';
import {
  Commitment,
  Fund,
  InvestorEntity,
  Transaction,
  CapitalActivity,
  HedgeShareClass,
  InvestorHighWaterMark,
  SubscriptionRedemption,
} from '../models';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import DocumentService from '../services/DocumentService';
import InvestorStatementService from '../services/InvestorStatementService';
import { AppError } from '../middleware/errorHandler';

/** Roles that administer every investor; every other role is limited to its linked investor entity. */
export const PRIVILEGED_PORTAL_ROLES = ['admin', 'manager'];

interface PortalUser {
  id?: number;
  role?: string;
  email?: string;
  investorEntityId?: number | null;
}

export interface ScopedInvestor {
  /** null only for an admin / manager when the database has no investor entities. */
  investorEntityId: number | null;
  privileged: boolean;
}

const portalUser = (req: Request): PortalUser => {
  const user = (req as any).user as PortalUser | undefined;
  if (!user) {
    throw new AppError('User not authenticated', 401);
  }
  return user;
};

const parseId = (value: unknown, name: string): number => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(`${name} must be a positive integer`, 400);
  }
  return id;
};

const firstQueryValue = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

const isPresent = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

/**
 * Investor entity whose portal data this request may read.
 *
 * admin / manager: `?investorEntityId=` (or `:investorId`) when given, otherwise the first investor
 * entity by id; null when there are none. Every other role: the investor entity linked to the
 * user account (403 when unlinked); asking for any other investor is a 403.
 */
export async function resolveScopedInvestorId(req: Request): Promise<ScopedInvestor> {
  const user = portalUser(req);
  const requested = isPresent(firstQueryValue(req.query.investorEntityId))
    ? firstQueryValue(req.query.investorEntityId)
    : req.params?.investorId;

  if (user.role && PRIVILEGED_PORTAL_ROLES.includes(user.role)) {
    if (isPresent(requested)) {
      const id = parseId(requested, 'investorEntityId');
      const investor = await InvestorEntity.findByPk(id, { attributes: ['id'] });
      if (!investor) {
        throw new AppError('Investor not found', 404);
      }
      return { investorEntityId: id, privileged: true };
    }
    const first = await InvestorEntity.findOne({ attributes: ['id'], order: [['id', 'ASC']] });
    return { investorEntityId: first ? first.id : null, privileged: true };
  }

  if (!user.investorEntityId) {
    throw new AppError('User account is not linked to an investor entity', 403);
  }
  if (isPresent(requested) && Number(requested) !== Number(user.investorEntityId)) {
    throw new AppError('Forbidden: cannot access another investor portal data', 403);
  }
  return { investorEntityId: Number(user.investorEntityId), privileged: false };
}

/**
 * Scoping for investor-level endpoints outside the portal (analytics). A non-privileged user
 * linked to an investor entity may only see that entity: a different requested investor is a 403
 * and an omitted one becomes theirs. Users not linked to an investor (internal staff) are not
 * restricted here.
 */
export function enforceLinkedInvestorScope(req: Request, requestedInvestorId?: unknown): number | undefined {
  const user = portalUser(req);
  const requested = isPresent(requestedInvestorId) ? requestedInvestorId : undefined;
  const privileged = !!user.role && PRIVILEGED_PORTAL_ROLES.includes(user.role);
  if (privileged || !user.investorEntityId) {
    return requested === undefined ? undefined : parseId(requested, 'investorId');
  }
  if (requested !== undefined && Number(requested) !== Number(user.investorEntityId)) {
    throw new AppError('Forbidden: cannot access another investor portal data', 403);
  }
  return Number(user.investorEntityId);
}

const dec = (value: unknown): Decimal => {
  if (value === null || value === undefined || value === '') return new Decimal(0);
  try {
    const d = new Decimal(value as Decimal.Value);
    return d.isFinite() ? d : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
};
const money = (d: Decimal): number => d.toDecimalPlaces(2).toNumber();

const fundSummary = (fund: any) =>
  fund
    ? { id: fund.id, name: fund.name, code: fund.code, assetClass: fund.assetClass, currency: fund.currency, status: fund.status }
    : null;

/** Funds the investor holds a (non-pending) commitment in. */
async function committedFundIds(investorEntityId: number): Promise<number[]> {
  const rows = await Commitment.findAll({
    where: { investorEntityId, status: { [Op.ne]: 'pending' } },
    attributes: ['fundId'],
  });
  return Array.from(new Set(rows.map(r => Number(r.fundId))));
}

/** 404 for admin / manager, 403 for LP users (do not reveal whether the fund exists). */
async function assertCommitmentInFund(scope: ScopedInvestor, fundId: number): Promise<void> {
  const commitment = await Commitment.findOne({
    where: { investorEntityId: scope.investorEntityId!, fundId, status: { [Op.ne]: 'pending' } },
    attributes: ['id'],
  });
  if (!commitment) {
    throw scope.privileged
      ? new AppError('No commitment found for investor in this fund', 404)
      : new AppError('Forbidden: investor has no commitment in this fund', 403);
  }
}

function requireInvestor(scope: ScopedInvestor): number {
  if (scope.investorEntityId === null) {
    throw new AppError('No investor entities exist', 404);
  }
  return scope.investorEntityId;
}

function parseFormat<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const raw = firstQueryValue(value);
  if (!isPresent(raw)) return fallback;
  const format = String(raw).toLowerCase() as T;
  if (!allowed.includes(format)) {
    throw new AppError(`format must be one of: ${allowed.join(', ')}`, 400);
  }
  return format;
}

function parseOptionalDate(value: unknown, name: string): Date | undefined {
  const raw = firstQueryValue(value);
  if (!isPresent(raw)) return undefined;
  const date = new Date(String(raw));
  if (Number.isNaN(date.getTime())) {
    throw new AppError(`Invalid ${name}`, 400);
  }
  return date;
}

export function parseTaxYear(value: unknown): number {
  const raw = firstQueryValue(value);
  if (!isPresent(raw)) return new Date().getUTCFullYear() - 1;
  const year = Number(raw);
  if (!Number.isInteger(year)) {
    throw new AppError('taxYear must be a four-digit year', 400);
  }
  return year;
}

const safeFileToken = (value: unknown): string => String(value ?? '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 60) || 'fund';

/** Documents may never leak storage details to the portal. */
const documentView = (d: any) => ({
  id: d.id,
  name: d.name,
  originalName: d.originalName,
  category: d.category,
  entityType: d.entityType,
  entityId: d.entityId,
  size: d.size,
  mimeType: d.mimeType,
  uploadDate: d.uploadDate,
  status: d.status,
  version: d.version,
  accessLevel: d.accessLevel,
  tags: d.tags ?? [],
});

export class LpPortalController {
  /** GET /overview */
  async getOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await resolveScopedInvestorId(req);
      const availableInvestors = scope.privileged
        ? (await InvestorEntity.findAll({ attributes: ['id', 'name', 'legalName', 'type'], order: [['id', 'ASC']] }))
            .map(i => ({ id: i.id, name: i.name, legalName: i.legalName, type: i.type }))
        : undefined;

      if (scope.investorEntityId === null) {
        res.status(200).json({
          success: true,
          data: {
            investor: null,
            summary: { totalCommitment: 0, totalCalled: 0, totalReturned: 0, unfunded: 0, hedgeNav: 0, activeFundsCount: 0 },
            commitments: [],
            recentTransactions: [],
            ...(availableInvestors ? { availableInvestors } : {}),
          },
        });
        return;
      }

      const investorEntityId = scope.investorEntityId;
      const [investor, commitments, positions] = await Promise.all([
        InvestorEntity.findByPk(investorEntityId, {
          attributes: ['id', 'name', 'legalName', 'type', 'entityType', 'domicile', 'kycStatus', 'amlStatus'],
        }),
        Commitment.findAll({
          where: { investorEntityId, status: { [Op.ne]: 'pending' } },
          include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'assetClass', 'currency', 'status'] }],
          order: [['commitmentDate', 'DESC']],
        }),
        InvestorHighWaterMark.findAll({
          where: { investorEntityId },
          include: [{ model: HedgeShareClass, as: 'shareClass', attributes: ['id', 'currentNavPerShare'] }],
        }),
      ]);
      if (!investor) {
        throw new AppError('Investor not found', 404);
      }

      const commitmentIds = commitments.map(c => c.id);
      const recentTransactions = commitmentIds.length
        ? await Transaction.findAll({
            where: { commitmentId: { [Op.in]: commitmentIds }, isReversed: { [Op.not]: true } } as any,
            include: [{ model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] }],
            order: [['transactionDate', 'DESC'], ['id', 'DESC']],
            limit: 10,
          })
        : [];

      const sum = (field: 'commitmentAmount' | 'capitalCalled' | 'capitalReturned' | 'unfundedCommitment') =>
        commitments.reduce((s, c) => s.plus(dec((c as any)[field])), new Decimal(0));
      const hedgeNav = positions.reduce(
        (s, p) => s.plus(dec(p.currentShares).times(dec((p as any).shareClass?.currentNavPerShare))),
        new Decimal(0)
      );

      res.status(200).json({
        success: true,
        data: {
          investor,
          summary: {
            totalCommitment: money(sum('commitmentAmount')),
            totalCalled: money(sum('capitalCalled')),
            totalReturned: money(sum('capitalReturned')),
            unfunded: money(sum('unfundedCommitment')),
            hedgeNav: money(hedgeNav),
            activeFundsCount: new Set(commitments.filter(c => c.status === 'active').map(c => c.fundId)).size,
          },
          commitments: commitments.map(c => ({
            id: c.id,
            fund: fundSummary((c as any).fund),
            commitmentAmount: money(dec(c.commitmentAmount)),
            capitalCalled: money(dec(c.capitalCalled)),
            capitalReturned: money(dec(c.capitalReturned)),
            unfundedCommitment: money(dec(c.unfundedCommitment)),
            commitmentDate: c.commitmentDate,
            status: c.status,
          })),
          recentTransactions: recentTransactions.map(t => ({
            id: t.id,
            fund: fundSummary((t as any).fund),
            transactionDate: t.transactionDate,
            transactionType: t.transactionType,
            description: t.description,
            amount: money(dec(t.amount)),
            currency: t.currency,
            direction: t.direction,
          })),
          ...(availableInvestors ? { availableInvestors } : {}),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /** GET /capital-notices: capital call and distribution notices for the investor. */
  async getCapitalNotices(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await resolveScopedInvestorId(req);
      if (scope.investorEntityId === null) {
        res.status(200).json({ success: true, data: { notices: [], total: 0 } });
        return;
      }
      const investorEntityId = scope.investorEntityId;
      const activityInclude = {
        model: CapitalActivity,
        as: 'capitalActivity',
        attributes: ['id', 'eventType', 'eventNumber', 'eventDate', 'dueDate', 'description', 'status', 'purpose', 'currency'],
      };
      const fundInclude = { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'assetClass', 'currency', 'status'] };

      const [calls, distributions] = await Promise.all([
        CapitalAllocation.findAll({ where: { investorEntityId }, include: [activityInclude, fundInclude] }),
        DistributionAllocation.findAll({ where: { investorEntityId }, include: [activityInclude, fundInclude] }),
      ]);

      const notices = [
        ...calls.map(a => {
          const activity = (a as any).capitalActivity;
          return {
            noticeType: 'capital_call' as const,
            allocationId: a.id,
            capitalActivityId: a.capitalActivityId,
            eventNumber: activity?.eventNumber ?? null,
            description: activity?.description ?? null,
            purpose: activity?.purpose ?? null,
            activityStatus: activity?.status ?? null,
            fund: fundSummary((a as any).fund),
            noticeDate: a.allocationDate,
            dueDate: a.dueDate ?? activity?.dueDate ?? null,
            amount: money(dec(a.allocationAmount)),
            paidAmount: money(dec(a.paidAmount)),
            paidDate: a.paidDate ?? null,
            status: a.status,
          };
        }),
        ...distributions.map(a => {
          const activity = (a as any).capitalActivity;
          return {
            noticeType: 'distribution' as const,
            allocationId: a.id,
            capitalActivityId: a.capitalActivityId,
            eventNumber: activity?.eventNumber ?? null,
            description: activity?.description ?? null,
            purpose: activity?.purpose ?? null,
            activityStatus: activity?.status ?? null,
            fund: fundSummary((a as any).fund),
            noticeDate: a.distributionDate,
            paymentDate: a.paymentDate ?? null,
            grossAmount: money(dec(a.totalDistribution)),
            returnOfCapital: money(dec(a.returnOfCapital)),
            gain: money(dec(a.gain)),
            taxWithholding: money(dec(a.taxWithholding)),
            netAmount: money(dec(a.netDistribution)),
            status: a.status,
          };
        }),
      ].sort((x, y) => new Date(y.noticeDate as any).getTime() - new Date(x.noticeDate as any).getTime());

      res.status(200).json({ success: true, data: { notices, total: notices.length } });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /documents: documents attached to the investor itself or to funds it is committed to.
   * LP users do not see internal-only or rejected documents.
   */
  async getDocuments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await resolveScopedInvestorId(req);
      if (scope.investorEntityId === null) {
        res.status(200).json({ success: true, data: { documents: [], total: 0 } });
        return;
      }
      const investorEntityId = scope.investorEntityId;
      const fundIds = new Set(await committedFundIds(investorEntityId));
      const documentService = new DocumentService();
      const max = 1000;

      const [investorDocs, fundDocs] = await Promise.all([
        documentService.searchDocuments({ entityType: 'investor', entityId: investorEntityId }, max, 0),
        fundIds.size > 0
          ? documentService.searchDocuments({ entityType: 'fund' }, max, 0)
          : Promise.resolve({ documents: [], total: 0 }),
      ]);

      const documents = [
        ...investorDocs.documents.filter(d => d.entityType === 'investor' && Number(d.entityId) === investorEntityId),
        ...fundDocs.documents.filter(d => d.entityType === 'fund' && fundIds.has(Number(d.entityId))),
      ]
        .filter(d => scope.privileged || (d.accessLevel !== 'internal' && d.status !== 'rejected'))
        .sort((a, b) => new Date(b.uploadDate).getTime() - new Date(a.uploadDate).getTime())
        .map(documentView);

      res.status(200).json({ success: true, data: { documents, total: documents.length } });
    } catch (error) {
      next(error);
    }
  }

  /** GET /hedge-positions: share-class positions, high-water marks and subscription / redemption orders. */
  async getHedgePositions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await resolveScopedInvestorId(req);
      if (scope.investorEntityId === null) {
        res.status(200).json({ success: true, data: { positions: [], orders: [], totalNav: 0 } });
        return;
      }
      const investorEntityId = scope.investorEntityId;
      const shareClassInclude = {
        model: HedgeShareClass,
        as: 'shareClass',
        attributes: ['id', 'name', 'code', 'currency', 'currentNavPerShare', 'managementFeeRate', 'performanceFeeRate', 'hurdleRate', 'lockUpMonths', 'noticePeriodDays', 'status'],
      };
      const fundInclude = { model: Fund, as: 'fund', attributes: ['id', 'name', 'code', 'assetClass', 'currency', 'status'] };

      const [marks, orders] = await Promise.all([
        InvestorHighWaterMark.findAll({
          where: { investorEntityId },
          include: [shareClassInclude, fundInclude],
          order: [['subscriptionDate', 'ASC']],
        }),
        SubscriptionRedemption.findAll({
          where: { investorEntityId },
          include: [shareClassInclude, fundInclude],
          order: [['requestDate', 'DESC'], ['id', 'DESC']],
        }),
      ]);

      let totalNav = new Decimal(0);
      const positions = marks.map(m => {
        const shareClass = (m as any).shareClass;
        const navPerShare = dec(shareClass?.currentNavPerShare);
        const currentNav = dec(m.currentShares).times(navPerShare);
        const invested = dec(m.investedCapital);
        totalNav = totalNav.plus(currentNav);
        return {
          id: m.id,
          fund: fundSummary((m as any).fund),
          shareClass: shareClass
            ? { id: shareClass.id, name: shareClass.name, code: shareClass.code, currency: shareClass.currency, status: shareClass.status }
            : null,
          seriesCode: m.seriesCode,
          subscriptionDate: m.subscriptionDate,
          lockUpExpiryDate: m.lockUpExpiryDate ?? null,
          currentShares: dec(m.currentShares).toNumber(),
          navPerShare: navPerShare.toNumber(),
          currentNav: money(currentNav),
          investedCapital: money(invested),
          unrealizedGainLoss: money(currentNav.minus(invested)),
          highWaterMarkNav: money(dec(m.highWaterMarkNav)),
          aboveHighWaterMark: currentNav.gt(dec(m.highWaterMarkNav)),
          lossCarryforward: money(dec(m.lossCarryforward)),
          sidePocketBalance: money(dec(m.sidePocketBalance)),
          crystallizedPerformanceFee: money(dec(m.crystallizedPerformanceFee)),
          lastCrystallizationDate: m.lastCrystallizationDate ?? null,
        };
      });

      res.status(200).json({
        success: true,
        data: {
          positions,
          orders: orders.map(o => ({
            id: o.id,
            fund: fundSummary((o as any).fund),
            shareClass: (o as any).shareClass
              ? { id: (o as any).shareClass.id, name: (o as any).shareClass.name, code: (o as any).shareClass.code }
              : null,
            orderType: o.orderType,
            seriesCode: o.seriesCode ?? null,
            requestDate: o.requestDate,
            settlementDate: o.settlementDate,
            requestedAmount: money(dec(o.requestedAmount)),
            approvedAmount: money(dec(o.approvedAmount)),
            gatedAmount: money(dec(o.gatedAmount)),
            navPerShare: o.navPerShare ? dec(o.navPerShare).toNumber() : null,
            shares: dec(o.shares).toNumber(),
            status: o.status,
            lockUpExpiryDate: o.lockUpExpiryDate ?? null,
          })),
          totalNav: money(totalNav),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /** GET /ilpa-statement/:fundId (?startDate=&endDate=&format=json|csv) */
  async getIlpaStatement(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await resolveScopedInvestorId(req);
      const investorEntityId = requireInvestor(scope);
      const fundId = parseId(req.params.fundId, 'fundId');
      const format = parseFormat(req.query.format, ['json', 'csv'] as const, 'json');
      await assertCommitmentInFund(scope, fundId);

      const report = await InvestorStatementService.generateIlpaQuarterlyReport(fundId, {
        investorId: investorEntityId,
        startDate: parseOptionalDate(req.query.startDate, 'startDate'),
        endDate: parseOptionalDate(req.query.endDate, 'endDate'),
      });

      if (format === 'csv') {
        const filename = `ILPA_${safeFileToken(report.fundSummary.code)}_${report.period.quarter}_investor-${investorEntityId}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.status(200).send(InvestorStatementService.formatIlpaReportCsv(report));
        return;
      }
      res.status(200).json({ success: true, data: report });
    } catch (error) {
      next(error);
    }
  }

  /** GET /k1/:fundId (?taxYear=&format=json|pdf) */
  async getK1(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const scope = await resolveScopedInvestorId(req);
      const investorEntityId = requireInvestor(scope);
      const fundId = parseId(req.params.fundId, 'fundId');
      const format = parseFormat(req.query.format, ['json', 'pdf'] as const, 'json');
      const taxYear = parseTaxYear(req.query.taxYear);
      await assertCommitmentInFund(scope, fundId);

      const k1 = await InvestorStatementService.generateScheduleK1Package(investorEntityId, fundId, taxYear);
      if (format === 'pdf') {
        const pdf = await InvestorStatementService.renderScheduleK1Pdf(k1);
        const filename = `K1_${taxYear}_${safeFileToken(k1.partnershipInfo.code)}_investor-${investorEntityId}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', String(pdf.length));
        res.status(200).end(pdf);
        return;
      }
      res.status(200).json({ success: true, data: k1 });
    } catch (error) {
      next(error);
    }
  }
}

export { parseFormat, parseOptionalDate, parseId, safeFileToken };

export default new LpPortalController();
