import { NextFunction, Response } from 'express';
import { AppError } from '../middleware/errorHandler';
import type { AuthRequest } from '../middleware/auth';
import { fundBankProfiles, wireChanges } from '../services/banking';
import { BankingError } from '../services/banking/paymentBatchService';
import { WIRE_CHANGE_STATUSES } from '../models/WireChangeRequest';
import { BANK_ACCOUNT_STATUSES } from '../models/InvestorBankAccount';
import { Actor, lpInvestorScope } from '../services/banking/wireChangeRules';
import { sendError, sendOk } from '../utils/respond';

export const parseId = (raw: unknown, label = 'id'): number => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(`Valid ${label} is required`, 400);
  return n;
};

const optionalId = (raw: unknown, label: string): number | undefined =>
  raw === undefined || raw === '' ? undefined : parseId(raw, label);

const optionalEnum = (raw: unknown, allowed: readonly string[], label: string): string | undefined => {
  if (raw === undefined || raw === '') return undefined;
  if (typeof raw !== 'string' || !allowed.includes(raw)) throw new AppError(`${label} must be one of ${allowed.join(', ')}`, 400);
  return raw;
};

export const actorOf = (req: AuthRequest): Actor => {
  if (!req.user?.id) throw new AppError('Not authenticated', 401);
  return { id: Number(req.user.id), role: req.user.role, investorEntityId: req.user.investorEntityId ?? null };
};

/** Bank-detail fields accepted from a request body; anything else (phones, emails) is ignored. */
const BANK_FIELDS = [
  'currency', 'accountHolderName', 'bankName', 'bankCountry', 'paymentRail', 'accountNumber', 'routingNumber',
  'iban', 'swiftBic', 'accountType', 'intermediaryBankName', 'intermediaryBic',
];
const bankDetailsFrom = (body: Record<string, unknown>) =>
  Object.fromEntries(BANK_FIELDS.filter((f) => f in body).map((f) => [f, body[f]]));

type Handler = (req: AuthRequest, res: Response) => Promise<void>;

export const wrap = (fn: Handler) => async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    await fn(req, res);
  } catch (error) {
    if (error instanceof BankingError) {
      sendError(res, error.statusCode, error.message, error.details);
      return;
    }
    next(error);
  }
};

export const BankingController = {
  // ---------- GP: accounts ----------
  listAccounts: wrap(async (req, res) => {
    const data = await wireChanges.listAccounts({
      investorEntityId: optionalId(req.query.investorEntityId, 'investorEntityId'),
      status: optionalEnum(req.query.status, BANK_ACCOUNT_STATUSES, 'status'),
      currency: typeof req.query.currency === 'string' && /^[A-Z]{3}$/.test(req.query.currency) ? req.query.currency : undefined,
    });
    sendOk(res, data);
  }),

  getAccount: wrap(async (req, res) => {
    sendOk(res, await wireChanges.getAccount(parseId(req.params.id)));
  }),

  // ---------- GP: wire changes ----------
  listWireChanges: wrap(async (req, res) => {
    const data = await wireChanges.listWireChanges({
      investorEntityId: optionalId(req.query.investorEntityId, 'investorEntityId'),
      status: optionalEnum(req.query.status, WIRE_CHANGE_STATUSES, 'status'),
    });
    sendOk(res, data);
  }),

  getWireChange: wrap(async (req, res) => {
    const { view } = await wireChanges.getWireChange(parseId(req.params.id));
    sendOk(res, view);
  }),

  createWireChange: wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await wireChanges.createWireChangeRequest({
      actor: actorOf(req),
      investorEntityId: parseId(body.investorEntityId, 'investorEntityId'),
      details: bankDetailsFrom(body),
      reason: body.reason,
    });
    sendOk(res, { ...result.request, warnings: result.warnings }, { status: 201 });
  }),

  recordCallback: wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { view } = await wireChanges.recordCallback({
      actor: actorOf(req),
      requestId: parseId(req.params.id),
      contactId: body.contactId,
      contactName: body.contactName,
      calledAt: body.calledAt,
      outcome: body.outcome,
      notes: body.notes,
    });
    sendOk(res, view);
  }),

  resubmitWireChange: wrap(async (req, res) => {
    const { view } = await wireChanges.resubmitForApproval(actorOf(req), parseId(req.params.id));
    sendOk(res, view);
  }),

  rejectWireChange: wrap(async (req, res) => {
    const { view } = await wireChanges.rejectWireChange(actorOf(req), parseId(req.params.id), req.body?.reason);
    sendOk(res, view);
  }),

  // ---------- LP self-service (role viewer, own investor only) ----------
  lpAccounts: wrap(async (req, res) => {
    const investorEntityId = lpInvestorScope(actorOf(req), req.query.investorEntityId);
    const data = await wireChanges.listAccounts({ investorEntityId });
    sendOk(res, data.filter((a) => a.status === 'active' || a.status === 'pending_verification').map(({ verification: _v, ...rest }) => rest));
  }),

  lpWireChanges: wrap(async (req, res) => {
    const investorEntityId = lpInvestorScope(actorOf(req), req.query.investorEntityId);
    sendOk(res, await wireChanges.listWireChanges({ investorEntityId }, true));
  }),

  lpGetWireChange: wrap(async (req, res) => {
    const investorEntityId = lpInvestorScope(actorOf(req));
    const { request, view } = await wireChanges.getWireChange(parseId(req.params.id), { forLp: true });
    if (request.investorEntityId !== investorEntityId) throw new AppError('Wire change request not found', 404);
    sendOk(res, view);
  }),

  lpCreateWireChange: wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const actor = actorOf(req);
    const investorEntityId = lpInvestorScope(actor, body.investorEntityId);
    const result = await wireChanges.createWireChangeRequest({ actor, investorEntityId, details: bankDetailsFrom(body), reason: body.reason });
    sendOk(res, result.request, { status: 201, message: 'Request received. We will call you on a phone number we already hold before anything changes.' });
  }),

  // ---------- fund bank profiles ----------
  listProfiles: wrap(async (_req, res) => {
    sendOk(res, await fundBankProfiles.listProfiles());
  }),

  getProfile: wrap(async (req, res) => {
    const profile = await fundBankProfiles.getProfile(parseId(req.params.fundId, 'fundId'));
    sendOk(res, profile ? fundBankProfiles.serializeProfile(profile) : null);
  }),

  upsertProfile: wrap(async (req, res) => {
    const data = await fundBankProfiles.upsertProfile(parseId(req.params.fundId, 'fundId'), (req.body ?? {}) as Record<string, unknown>, actorOf(req).id);
    sendOk(res, data);
  }),
};

export default BankingController;
