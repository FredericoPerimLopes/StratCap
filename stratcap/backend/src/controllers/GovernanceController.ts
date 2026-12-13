import { Response } from 'express';
import { Op } from 'sequelize';
import sequelize from '../db/database';
import { AuthRequest } from '../middleware/auth';
import ApprovalPolicy from '../models/ApprovalPolicy';
import ApprovalRequest from '../models/ApprovalRequest';
import User from '../models/User';
import {
  approvalService,
  appendAuditEntry,
  ApprovalError,
  DEFAULT_POLICIES,
  maskSensitive,
  POLICY_ALIASES,
  RequestRecord,
} from '../services/governance';
import { toRequestRecord } from '../services/governance/sequelizeStore';

const actorOf = (req: AuthRequest) => ({ id: req.user!.id, role: req.user!.role });

const sendError = (res: Response, error: unknown): void => {
  if (error instanceof ApprovalError) {
    res.status(error.statusCode).json({ success: false, error: error.message, ...error.details });
    return;
  }
  res.status(500).json({ success: false, error: error instanceof Error ? error.message : 'Internal server error' });
};

const expireStale = () =>
  ApprovalRequest.update({ status: 'expired' } as any, { where: { status: 'pending', expiresAt: { [Op.lte]: new Date() } } });

const userNames = async (ids: number[]): Promise<Map<number, { id: number; name: string; email: string }>> => {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const users = await User.findAll({ where: { id: unique }, attributes: ['id', 'firstName', 'lastName', 'email'] });
  return new Map(users.map((u) => [u.id, { id: u.id, name: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim() || u.email, email: u.email }]));
};

const present = async (records: RequestRecord[], req: AuthRequest, withPayload = false) => {
  const names = await userNames(records.flatMap((r) => [r.makerId, ...r.decisions.map((d) => d.userId)]));
  const actor = actorOf(req);
  return records.map((r) => ({
    id: r.id,
    actionType: r.actionType,
    policyKey: r.policyKey,
    entityType: r.entityType,
    entityId: r.entityId,
    fundId: r.fundId ?? null,
    amount: r.amount ?? null,
    summary: r.summary,
    status: r.status,
    maker: names.get(r.makerId) ?? { id: r.makerId, name: `User ${r.makerId}`, email: '' },
    requiredApprovals: r.requiredApprovals,
    approvalsReceived: r.decisions.filter((d) => d.decision === 'approved').length,
    approverRoles: r.approverRoles,
    decisions: r.decisions.map((d) => ({ ...d, user: names.get(d.userId) ?? null })),
    expiresAt: r.expiresAt,
    decidedAt: r.decidedAt ?? null,
    executedAt: r.executedAt ?? null,
    createdAt: r.createdAt,
    executionError: r.executionError ?? null,
    canDecide: approvalService.canDecide(r, actor),
    canCancel: r.status === 'pending' && (r.makerId === actor.id || actor.role === 'admin'),
    ...(withPayload
      ? { payload: maskSensitive(r.payload), payloadHash: r.payloadHash, executionResult: maskSensitive(r.executionResult ?? null) }
      : {}),
  }));
};

const pageOf = (req: AuthRequest) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  return { page, limit, offset: (page - 1) * limit };
};

class GovernanceController {
  /** Pending requests the caller may approve or reject now. */
  inbox = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      await expireStale();
      const actor = actorOf(req);
      const rows = await ApprovalRequest.findAll({
        where: { status: 'pending', makerId: { [Op.ne]: actor.id } },
        order: [['createdAt', 'ASC']],
        limit: 500,
      });
      const records = rows.map(toRequestRecord).filter((r) => approvalService.canDecide(r, actor));
      res.json({ success: true, data: await present(records, req) });
    } catch (error) {
      sendError(res, error);
    }
  };

  /** Requests the caller submitted. */
  mine = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      await expireStale();
      const { page, limit, offset } = pageOf(req);
      const where: Record<string, unknown> = { makerId: req.user!.id };
      if (req.query.status) where.status = String(req.query.status);
      const { rows, count } = await ApprovalRequest.findAndCountAll({ where, order: [['createdAt', 'DESC']], limit, offset });
      res.json({
        success: true,
        data: await present(rows.map(toRequestRecord), req),
        pagination: { page, limit, total: count, totalPages: Math.ceil(count / limit) },
      });
    } catch (error) {
      sendError(res, error);
    }
  };

  detail = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const row = await ApprovalRequest.findByPk(Number(req.params.id));
      if (!row) {
        res.status(404).json({ success: false, error: 'Approval request not found' });
        return;
      }
      const record = toRequestRecord(row);
      const actor = actorOf(req);
      const involved = record.makerId === actor.id || actor.role === 'admin'
        || record.approverRoles.includes(actor.role) || record.decisions.some((d) => d.userId === actor.id);
      if (!involved) {
        res.status(403).json({ success: false, error: 'Not authorized to view this approval request' });
        return;
      }
      const [data] = await present([record], req, true);
      res.json({ success: true, data });
    } catch (error) {
      sendError(res, error);
    }
  };

  private decide = (kind: 'approve' | 'reject' | 'cancel') => async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const comment = typeof req.body?.comment === 'string' ? req.body.comment : null;
      const outcome = await approvalService[kind](Number(req.params.id), actorOf(req), comment);
      const [data] = await present([outcome.request], req, true);
      res.json({ success: true, executed: outcome.executed, data });
    } catch (error) {
      sendError(res, error);
    }
  };

  approve = this.decide('approve');
  reject = this.decide('reject');
  cancel = this.decide('cancel');

  listPolicies = async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const rows = await ApprovalPolicy.findAll({ order: [['actionType', 'ASC']] });
      const byKey = new Map(rows.map((r) => [r.actionType, r.get({ plain: true })]));
      for (const [key, def] of Object.entries(DEFAULT_POLICIES)) {
        if (!byKey.has(key)) byKey.set(key, { ...def, id: null, persisted: false } as any);
      }
      const data = [...byKey.values()].map((p: any) => ({
        ...p,
        coversActions: [p.actionType, ...Object.keys(POLICY_ALIASES).filter((a) => POLICY_ALIASES[a] === p.actionType)],
      }));
      res.json({ success: true, data });
    } catch (error) {
      sendError(res, error);
    }
  };

  updatePolicy = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const actionType = String(req.params.actionType);
      const body = req.body as Record<string, unknown>;
      const result = await sequelize.transaction(async (transaction) => {
        let row = await ApprovalPolicy.findOne({ where: { actionType }, transaction, lock: transaction.LOCK.UPDATE });
        const fallback = DEFAULT_POLICIES[actionType];
        if (!row && !fallback) throw new ApprovalError(`Unknown action type ${actionType}`, 404);
        const before = row ? row.get({ plain: true }) : { ...fallback };
        const next = {
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : before.enabled,
          thresholdAmount: body.thresholdAmount !== undefined
            ? (body.thresholdAmount === null || body.thresholdAmount === '' ? null : String(body.thresholdAmount))
            : before.thresholdAmount ?? null,
          approverRoles: body.approverRoles !== undefined ? [...new Set(body.approverRoles as string[])] : before.approverRoles,
          requiredApprovals: body.requiredApprovals !== undefined ? Number(body.requiredApprovals) : before.requiredApprovals,
          expiryHours: body.expiryHours !== undefined ? Number(body.expiryHours) : before.expiryHours,
          description: body.description !== undefined ? String(body.description).slice(0, 255) : before.description,
        };
        if (before.mandatory && (!next.enabled || next.thresholdAmount !== null)) {
          throw new ApprovalError(`${actionType} is a mandatory four-eyes policy: it cannot be disabled or given a threshold`, 400);
        }
        if (row) {
          await row.update({ ...next, updatedBy: req.user!.id }, { transaction });
        } else {
          row = await ApprovalPolicy.create(
            { actionType, mandatory: Boolean(before.mandatory), ...next, updatedBy: req.user!.id },
            { transaction },
          );
        }
        const after = row.get({ plain: true });
        await appendAuditEntry(
          {
            entityType: 'approval_policy',
            entityId: row.id,
            action: 'update',
            userId: req.user!.id,
            oldValues: pick(before, Object.keys(next)),
            newValues: pick(after, Object.keys(next)),
            metadata: { actionType },
            description: `Approval policy ${actionType} updated`,
            ipAddress: req.ip || undefined,
            userAgent: req.get('user-agent') || undefined,
          },
          { transaction },
        );
        return after;
      });
      res.json({ success: true, data: result });
    } catch (error) {
      sendError(res, error);
    }
  };
}

const pick = (source: Record<string, any>, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((k) => [k, source[k] ?? null]));

export default new GovernanceController();
