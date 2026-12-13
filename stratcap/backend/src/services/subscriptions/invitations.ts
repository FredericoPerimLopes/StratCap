import crypto from 'crypto';
import Joi from 'joi';
import { Op } from 'sequelize';
import sequelize from '../../db/database';
import Fund from '../../models/Fund';
import InvestorEntity from '../../models/InvestorEntity';
import User from '../../models/User';
import { PasswordResetToken } from '../../models/PasswordResetToken';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import { AppError } from '../../middleware/errorHandler';
import { INVESTOR_TYPE_KEYS, INVESTOR_TYPES, InvestorType } from './eligibility';
import { TERMINAL_STATUSES } from './stateMachine';
import { Actor, requireGpAction } from './access';
import { frontendBaseUrl, notifyInvestorUsers, queueEmail } from './notify';
import { computeDataHash } from './sensitive';

/**
 * Invitations reuse the password-reset token mechanism: a random 32-byte token is emailed, only
 * its SHA-256 is stored in "PasswordResetTokens" (single use, expiring), and the same hash is kept
 * on the application so an ordinary reset token cannot be replayed here.
 */
export const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

export function inviteTtlHours(): number {
  const n = Number(process.env.SUBSCRIPTION_INVITE_TTL_HOURS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 24 * 30) : 168;
}

export function applicationTtlDays(): number {
  const n = Number(process.env.SUBSCRIPTION_APPLICATION_TTL_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 365) : 60;
}

const openSchema = Joi.object({
  fundId: Joi.number().integer().positive().required(),
  investorEntityId: Joi.number().integer().positive(),
  prospect: Joi.object({
    legalName: Joi.string().trim().min(2).max(255).required(),
    name: Joi.string().trim().max(255).allow('', null),
    investorType: Joi.string().valid(...INVESTOR_TYPE_KEYS).required(),
    domicile: Joi.string().trim().uppercase().pattern(/^[A-Z]{2}$/).required(),
    email: Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(255).required(),
    firstName: Joi.string().trim().min(1).max(100).required(),
    lastName: Joi.string().trim().min(1).max(100).required(),
  }),
  message: Joi.string().trim().max(2000).allow('', null),
}).xor('investorEntityId', 'prospect');

export const acceptSchema = Joi.object({
  token: Joi.string().trim().pattern(/^[a-f0-9]{64}$/).required(),
  password: Joi.string().min(12).max(128).required()
    .pattern(/[a-z]/, 'lowercase').pattern(/[A-Z]/, 'uppercase').pattern(/\d/, 'digit')
    .messages({ 'string.pattern.name': 'password must contain a {{#name}} character' }),
});

async function issueInviteToken(userId: number, transaction: any): Promise<{ token: string; hash: string; expiresAt: Date }> {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = hashToken(token);
  const expiresAt = new Date(Date.now() + inviteTtlHours() * 3600 * 1000);
  await PasswordResetToken.create({ userId, token: hash, expiresAt, used: false }, { transaction });
  return { token, hash, expiresAt };
}

/** GP opens a subscription for an existing investor, or for a new prospect it creates and invites. */
export async function openSubscription(actor: Actor, body: unknown) {
  requireGpAction(actor);
  const { error, value } = openSchema.validate(body ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) throw new AppError(error.details.map((d) => d.message.replace(/"/g, '')).join('; '), 400);

  const fund = await Fund.findByPk(value.fundId);
  if (!fund) throw new AppError('Fund not found', 404);

  let inviteToken: string | null = null;
  const app = await sequelize.transaction(async (transaction) => {
    let investorEntityId: number;
    let invitedUserId: number | null = null;
    let invitedEmail: string | null = null;
    let inviteHash: string | null = null;
    let inviteExpiresAt: Date | null = null;
    let investorType: InvestorType | undefined;
    let legalName: string;

    if (value.prospect) {
      const p = value.prospect;
      const existingUser = await User.findOne({ where: { email: p.email }, transaction });
      if (existingUser) {
        throw new AppError('A user with this email already exists; open the subscription for their investor instead', 409);
      }
      investorType = p.investorType as InvestorType;
      const investor = await InvestorEntity.create({
        name: p.name || p.legalName,
        legalName: p.legalName,
        type: INVESTOR_TYPES[investorType].entityType,
        entityType: investorType,
        domicile: p.domicile,
        primaryEmail: p.email,
        primaryContact: `${p.firstName} ${p.lastName}`,
        kycStatus: 'pending',
        amlStatus: 'pending',
        metadata: { source: 'subscription_invite', invitedBy: actor.id },
      }, { transaction });
      // Unusable random password until the invitee sets one through the invitation link.
      const user = await User.create({
        email: p.email,
        password: crypto.randomBytes(32).toString('hex'),
        firstName: p.firstName,
        lastName: p.lastName,
        role: 'viewer',
        investorEntityId: investor.id,
        isActive: true,
      }, { transaction });
      investorEntityId = investor.id;
      invitedUserId = user.id;
      invitedEmail = p.email;
      legalName = p.legalName;
      const issued = await issueInviteToken(user.id, transaction);
      inviteToken = issued.token;
      inviteHash = issued.hash;
      inviteExpiresAt = issued.expiresAt;
    } else {
      const investor = await InvestorEntity.findByPk(value.investorEntityId, { transaction });
      if (!investor) throw new AppError('Investor not found', 404);
      investorEntityId = investor.id;
      legalName = investor.legalName;
      investorType = (INVESTOR_TYPE_KEYS as string[]).includes(String(investor.entityType)) ? investor.entityType as InvestorType : undefined;
    }

    const open = await SubscriptionApplication.findOne({
      where: { fundId: fund.id, investorEntityId, status: { [Op.notIn]: TERMINAL_STATUSES as unknown as string[] } },
      transaction,
    });
    if (open) throw new AppError(`Investor already has an open subscription (#${open.id}) in this fund`, 409);

    const now = new Date();
    const created = await SubscriptionApplication.create({
      fundId: fund.id,
      investorEntityId,
      status: 'invited',
      invitedUserId,
      invitedEmail,
      inviteTokenHash: inviteHash,
      inviteExpiresAt,
      currency: fund.currency || 'USD',
      data: investorType ? { profile: { investorType, legalName } } : {},
      statusHistory: [{ from: null, to: 'invited', by: actor.id, at: now.toISOString(), comment: value.message || null }],
      expiresAt: new Date(now.getTime() + applicationTtlDays() * 86400 * 1000),
      createdBy: actor.id,
      updatedBy: actor.id,
    }, { transaction });
    created.dataHash = computeDataHash(created);
    await created.save({ transaction });
    return created;
  });

  if (inviteToken && app.invitedEmail) {
    await queueEmail({
      toEmail: app.invitedEmail,
      recipientId: Number(app.invitedUserId),
      recipientType: 'user',
      createdBy: actor.id,
      entityId: app.id,
      kind: 'subscription_invitation',
      email: {
        subject: `Invitation to subscribe to ${fund.name}`,
        paragraphs: [
          `You have been invited to subscribe to ${fund.name}.`,
          `Use the link below to set your password and start your application. The link can be used once and expires in ${inviteTtlHours()} hours.`,
          ...(value.message ? [value.message] : []),
        ],
        link: { label: 'Accept the invitation', url: `${frontendBaseUrl()}/accept-invitation?token=${inviteToken}` },
      },
    });
  }
  await notifyInvestorUsers(app, 'opened', actor.id, fund.name);
  return app;
}

async function findValidInvite(token: string, transaction?: any) {
  const hash = hashToken(token);
  const row = await PasswordResetToken.findOne({
    where: { token: hash, used: false, expiresAt: { [Op.gt]: new Date() } },
    transaction,
    lock: transaction ? transaction.LOCK.UPDATE : undefined,
  });
  if (!row) return null;
  const app = await SubscriptionApplication.findOne({ where: { inviteTokenHash: hash }, transaction });
  if (!app || Number(app.invitedUserId) !== Number(row.userId)) return null;
  return { row, app };
}

/** Public: what an invitation is for, without consuming it. */
export async function inspectInvitation(token: unknown) {
  const { error, value } = acceptSchema.extract('token').validate(token);
  if (error) throw new AppError('Invalid or expired invitation', 400);
  const found = await findValidInvite(value);
  if (!found) throw new AppError('Invalid or expired invitation', 400);
  const fund = await Fund.findByPk(found.app.fundId, { attributes: ['id', 'name'] });
  return { email: found.app.invitedEmail, fundName: fund?.name ?? null, expiresAt: found.row.expiresAt };
}

/** Public: sets the invitee's password and consumes the token (single use). */
export async function acceptInvitation(body: unknown, meta: { ipAddress?: string; userAgent?: string }) {
  const { error, value } = acceptSchema.validate(body ?? {}, { abortEarly: false });
  if (error) throw new AppError(error.details.map((d) => d.message.replace(/"/g, '')).join('; '), 400);
  return sequelize.transaction(async (transaction) => {
    const found = await findValidInvite(value.token, transaction);
    if (!found) throw new AppError('Invalid or expired invitation', 400);
    const user = await User.findByPk(found.row.userId, { transaction });
    if (!user || !user.isActive) throw new AppError('Invalid or expired invitation', 400);
    user.password = value.password;
    user.passwordChangedAt = new Date();
    await user.save({ transaction });
    found.row.markAsUsed(meta.ipAddress, meta.userAgent?.slice(0, 500));
    await found.row.save({ transaction });
    // Any other outstanding link for this user dies with it.
    await PasswordResetToken.update(
      { used: true, usedAt: new Date() },
      { where: { userId: user.id, used: false }, transaction },
    );
    return { email: user.email, applicationId: found.app.id };
  });
}
