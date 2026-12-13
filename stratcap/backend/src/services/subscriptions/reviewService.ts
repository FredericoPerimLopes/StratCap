import crypto from 'crypto';
import Joi from 'joi';
import sequelize from '../../db/database';
import Fund from '../../models/Fund';
import InvestorEntity from '../../models/InvestorEntity';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import SubscriptionSignature from '../../models/SubscriptionSignature';
import { AppError } from '../../middleware/errorHandler';
import { Actor, loadScopedApplication, requireGpAction } from './access';
import { checkCommitmentAmount, loadCapacityContext, parseAmount, resolveShareClass } from './amounts';
import { afterDataChange, setDataSection, transition } from './common';
import { evaluateEligibility, fundInvestorRequirement } from './eligibility';
import { KYC_ITEMS, kycOutstanding, kycUpdateSchema } from './kyc';
import { notifyInvestorUsers } from './notify';
import { REVIEW_SECTIONS, SectionValidationError } from './sections';
import { applicationView } from './view';

const commentText = Joi.string().trim().min(1).max(4000);

function parse<T>(schema: Joi.Schema, body: unknown): T {
  const { error, value } = schema.validate(body ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) throw new AppError(error.details.map((d) => d.message.replace(/"/g, '')).join('; '), 400);
  return value as T;
}

/** Runs one GP action on a locked application and returns the refreshed view. */
async function gpAction(
  actor: Actor,
  id: number,
  fn: (app: SubscriptionApplication, transaction: any) => Promise<void>,
): Promise<{ app: SubscriptionApplication; view: any }> {
  requireGpAction(actor);
  const app = await sequelize.transaction(async (transaction) => {
    const row = await loadScopedApplication(actor, id, { transaction, lock: true });
    await fn(row, transaction);
    row.updatedBy = actor.id;
    await row.save({ transaction });
    return row;
  });
  return { app, view: await applicationView(app, actor, { detail: true }) };
}

async function fundName(app: SubscriptionApplication): Promise<string> {
  const fund = await Fund.findByPk(app.fundId, { attributes: ['id', 'name'] });
  return fund?.name || `fund #${app.fundId}`;
}

export async function startReview(actor: Actor, id: number) {
  return (await gpAction(actor, id, async (app) => transition(app, 'under_review', actor.id, 'Review started'))).view;
}

export async function addSectionComment(actor: Actor, id: number, body: unknown) {
  const value = parse<{ section: string; comment: string }>(Joi.object({
    section: Joi.string().valid(...REVIEW_SECTIONS).required(),
    comment: commentText.required(),
  }), body);
  return (await gpAction(actor, id, async (app) => {
    if (!['submitted', 'under_review', 'approved', 'changes_requested'].includes(app.status)) {
      throw new AppError(`Comments are closed while the application is ${app.status}`, 409);
    }
    app.sectionComments = [...(app.sectionComments || []), {
      id: crypto.randomUUID(),
      section: value.section,
      comment: value.comment,
      authorId: actor.id,
      authorRole: actor.role,
      at: new Date().toISOString(),
      resolved: false,
    }];
  })).view;
}

export async function resolveSectionComment(actor: Actor, id: number, commentId: string, body: unknown) {
  const value = parse<{ resolved: boolean }>(Joi.object({ resolved: Joi.boolean().required() }), body);
  return (await gpAction(actor, id, async (app) => {
    if (!(app.sectionComments || []).some((c) => c.id === commentId)) throw new AppError('Comment not found', 404);
    app.sectionComments = (app.sectionComments || []).map((c) => (c.id === commentId ? { ...c, resolved: value.resolved } : c));
  })).view;
}

export async function updateKycChecklist(actor: Actor, id: number, body: unknown) {
  const value = parse<{ item: keyof typeof KYC_ITEMS; done: boolean; result?: string; reference?: string; note?: string }>(kycUpdateSchema, body);
  return (await gpAction(actor, id, async (app) => {
    if (!['submitted', 'under_review', 'approved'].includes(app.status)) {
      throw new AppError(`The KYC checklist is closed while the application is ${app.status}`, 409);
    }
    app.kycChecklist = {
      ...(app.kycChecklist || {}),
      [value.item]: {
        done: value.done,
        result: value.result ?? null,
        reference: value.reference || null,
        note: value.note || null,
        by: actor.id,
        byName: [actor.firstName, actor.lastName].filter(Boolean).join(' ') || actor.email || null,
        at: new Date().toISOString(),
      },
    };
  })).view;
}

export async function requestChanges(actor: Actor, id: number, body: unknown) {
  const value = parse<{ comment: string }>(Joi.object({ comment: commentText.required() }), body);
  const { app, view } = await gpAction(actor, id, async (row, transaction) => {
    transition(row, 'changes_requested', actor.id, value.comment);
    // Reopening an approved application voids any signature already given on it.
    await SubscriptionSignature.update(
      { status: 'invalidated', invalidatedAt: new Date(), invalidatedReason: 'Application reopened for changes' },
      { where: { applicationId: row.id, status: 'valid' }, transaction },
    );
    row.preparedDocument = null;
  });
  await notifyInvestorUsers(app, 'changes_requested', actor.id, await fundName(app), value.comment);
  return view;
}

/** Approval re-checks eligibility and capacity and requires a complete KYC checklist. */
export async function approveApplication(actor: Actor, id: number, body: unknown) {
  const value = parse<{ comment?: string }>(Joi.object({ comment: Joi.string().trim().max(4000).allow('', null) }), body);
  const { app, view } = await gpAction(actor, id, async (row, transaction) => {
    if (row.status !== 'under_review') throw new AppError(`Cannot approve an application that is ${row.status.replace('_', ' ')}`, 409);
    const outstanding = kycOutstanding(row);
    if (outstanding.length) throw new SectionValidationError('kyc', outstanding);
    const fund = await Fund.findByPk(row.fundId, { transaction });
    const data = row.data || {};
    const eligibility = evaluateEligibility(data.profile?.investorType, data.eligibility, fundInvestorRequirement((fund as any)?.settings));
    const ctx = await loadCapacityContext(row.fundId, row.investorClassId);
    const errors = [...eligibility.errors, ...checkCommitmentAmount(row.requestedAmount, ctx)];
    if (errors.length) throw new SectionValidationError('approval', errors);
    transition(row, 'approved', actor.id, value.comment || null);
    row.approvedAt = new Date();
    row.approvedBy = actor.id;
    const now = new Date();
    await InvestorEntity.update(
      { kycStatus: 'approved', kycDate: now, amlStatus: 'approved', amlDate: now },
      { where: { id: row.investorEntityId }, transaction },
    );
  });
  await notifyInvestorUsers(app, 'approved', actor.id, await fundName(app));
  return view;
}

export async function rejectApplication(actor: Actor, id: number, body: unknown) {
  const value = parse<{ reason: string }>(Joi.object({ reason: commentText.required() }), body);
  const { app, view } = await gpAction(actor, id, async (row) => {
    transition(row, 'rejected', actor.id, value.reason);
    row.rejectionReason = value.reason;
  });
  await notifyInvestorUsers(app, 'rejected', actor.id, await fundName(app), value.reason);
  return view;
}

/**
 * GP allocation (for example a cut-back on an oversubscribed close). It changes the application
 * data, so an investor signature already given is invalidated and must be given again.
 */
export async function setAllocation(actor: Actor, id: number, body: unknown) {
  const value = parse<{ amount: string; investorClassId?: number | null; comment?: string }>(Joi.object({
    amount: Joi.alternatives(Joi.string().trim(), Joi.number()).required(),
    investorClassId: Joi.number().integer().positive().allow(null),
    comment: Joi.string().trim().max(2000).allow('', null),
  }), body);
  return (await gpAction(actor, id, async (app, transaction) => {
    if (!['under_review', 'approved'].includes(app.status)) {
      throw new AppError(`Allocation can only change while under review or approved (now ${app.status})`, 409);
    }
    const requestedClass = value.investorClassId !== undefined ? value.investorClassId : app.investorClassId;
    const ctx = await loadCapacityContext(app.fundId, requestedClass);
    const shareClass = resolveShareClass(requestedClass, ctx);
    const errors = [...(shareClass.error ? [shareClass.error] : []), ...checkCommitmentAmount(value.amount, ctx)];
    if (errors.length) throw new SectionValidationError('investment', errors);
    const amount = parseAmount(value.amount)!.toFixed(2);
    const previous = app.data?.investment || {};
    setDataSection(app, 'investment', {
      ...previous,
      amount,
      investorClassId: shareClass.investorClassId,
      allocation: {
        by: actor.id,
        at: new Date().toISOString(),
        previousAmount: previous.amount ?? null,
        comment: value.comment || null,
      },
    });
    app.requestedAmount = amount;
    app.investorClassId = shareClass.investorClassId;
    await afterDataChange(app, 'GP changed the allocation', transaction);
  })).view;
}
