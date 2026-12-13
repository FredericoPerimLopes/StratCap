import Joi from 'joi';
import sequelize from '../../db/database';
import InvestorEntity from '../../models/InvestorEntity';
import InvestorNoticeContact, {
  NOTICE_CATEGORIES,
  NOTICE_CONTACT_ROLES,
  NoticeCategory,
} from '../../models/InvestorNoticeContact';
import { AppError } from '../../middleware/errorHandler';
import { enqueueEmail } from '../notifications/outbox';
import { renderSimpleEmail } from '../subscriptions/notify';

export { NOTICE_CATEGORIES, NOTICE_CONTACT_ROLES };
export type { NoticeCategory };

/** Contractually required: an investor can never be left without a recipient for these. */
export const REQUIRED_CATEGORIES: readonly NoticeCategory[] = ['capital_call', 'distribution'];

export const CATEGORY_LABELS: Record<NoticeCategory, string> = {
  capital_call: 'Capital call notices',
  distribution: 'Distribution notices',
  tax_k1: 'Tax documents (Schedule K-1)',
  statements: 'Capital account statements',
  general: 'General correspondence',
};

export const MAX_CONTACTS = 20;

export interface ContactInput {
  id?: number;
  name: string;
  email: string;
  role: string;
  categories: NoticeCategory[];
}

export interface NoticeRecipient {
  email: string;
  name: string;
  role: string | null;
  contactId: number | null;
  source: 'preference' | 'primary_email';
}

const contactSchema = Joi.object({
  id: Joi.number().integer().positive(),
  name: Joi.string().trim().min(1).max(255).required(),
  email: Joi.string().trim().lowercase().email({ tlds: { allow: false } }).max(255).required(),
  role: Joi.string().valid(...NOTICE_CONTACT_ROLES).required(),
  categories: Joi.array().items(Joi.string().valid(...NOTICE_CATEGORIES)).unique().default([]),
});
const setSchema = Joi.object({ contacts: Joi.array().items(contactSchema).max(MAX_CONTACTS).required() });

/**
 * Rules for a full contact set: unique emails, at most one primary contact, and — unless the set
 * is empty and the investor's primary email takes over — every required category has a recipient.
 */
export function validateContactSet(body: unknown, fallbackEmail: string | null | undefined): ContactInput[] {
  const { error, value } = setSchema.validate(body ?? {}, { abortEarly: false, stripUnknown: true });
  if (error) throw new AppError(error.details.map((d) => d.message.replace(/"/g, '')).join('; '), 400);
  const contacts = value.contacts as ContactInput[];
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    if (seen.has(c.email)) errors.push(`${c.email} is listed more than once`);
    seen.add(c.email);
  }
  if (contacts.filter((c) => c.role === 'primary').length > 1) errors.push('Only one contact can be the primary contact');
  if (contacts.length === 0) {
    if (!fallbackEmail) errors.push('Add at least one contact: the investor has no primary email to fall back to');
  } else {
    for (const category of REQUIRED_CATEGORIES) {
      if (!contacts.some((c) => c.categories.includes(category))) {
        errors.push(`${CATEGORY_LABELS[category]} are contractually required and need at least one recipient`);
      }
    }
  }
  if (errors.length) throw new AppError(errors.join('; '), 400);
  return contacts;
}

/**
 * Who receives a notice of `category`. With configured contacts, the contacts that opted in to
 * the category; without any, the investor's primary email (the behaviour before preferences).
 */
export function resolveRecipients(
  investor: { name?: string | null; primaryContact?: string | null; primaryEmail?: string | null; noticeContacts?: any[] | null },
  category: NoticeCategory,
): NoticeRecipient[] {
  const contacts = Array.isArray(investor.noticeContacts) ? investor.noticeContacts : [];
  if (contacts.length === 0) {
    return investor.primaryEmail
      ? [{ email: investor.primaryEmail, name: investor.primaryContact || investor.name || '', role: null, contactId: null, source: 'primary_email' }]
      : [];
  }
  const out: NoticeRecipient[] = [];
  const seen = new Set<string>();
  for (const c of contacts) {
    const categories: string[] = Array.isArray(c.categories) ? c.categories : [];
    const email = String(c.email || '').trim().toLowerCase();
    if (!email || !categories.includes(category) || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, name: c.name, role: c.role ?? null, contactId: c.id ?? null, source: 'preference' });
  }
  return out;
}

const contactView = (c: InvestorNoticeContact) => ({
  id: c.id,
  name: c.name,
  email: c.email,
  role: c.role,
  categories: c.categories || [],
  updatedAt: c.updatedAt,
});

export async function getNoticePreferences(investorEntityId: number) {
  const investor = await InvestorEntity.findByPk(investorEntityId, { attributes: ['id', 'name', 'primaryEmail', 'primaryContact'] });
  if (!investor) throw new AppError('Investor not found', 404);
  const contacts = await InvestorNoticeContact.findAll({ where: { investorEntityId }, order: [['id', 'ASC']] });
  const plain = contacts.map(contactView);
  return {
    investorEntityId,
    investorName: investor.name,
    contacts: plain,
    categories: NOTICE_CATEGORIES.map((key) => ({ key, label: CATEGORY_LABELS[key], required: REQUIRED_CATEGORIES.includes(key) })),
    roles: NOTICE_CONTACT_ROLES,
    usingFallback: plain.length === 0,
    fallbackEmail: investor.primaryEmail ?? null,
    recipients: Object.fromEntries(NOTICE_CATEGORIES.map((cat) => [
      cat,
      resolveRecipients({ ...investor.get({ plain: true }), noticeContacts: plain }, cat).map((r) => r.email),
    ])),
  };
}

/** Replaces the investor's contact set atomically; email changes are confirmed to the previous primary contact. */
export async function replaceNoticePreferences(investorEntityId: number, body: unknown, actor: { id: number; email?: string }) {
  const investor = await InvestorEntity.findByPk(investorEntityId, { attributes: ['id', 'name', 'primaryEmail', 'primaryContact'] });
  if (!investor) throw new AppError('Investor not found', 404);
  const contacts = validateContactSet(body, investor.primaryEmail);

  await sequelize.transaction(async (transaction) => {
    const existing = await InvestorNoticeContact.findAll({ where: { investorEntityId }, transaction, lock: transaction.LOCK.UPDATE });
    const byId = new Map(existing.map((c) => [c.id, c]));
    for (const c of contacts) {
      if (c.id !== undefined && !byId.has(c.id)) throw new AppError(`Contact ${c.id} does not belong to this investor`, 400);
    }
    // Captured before the updates below mutate these instances.
    const confirmTo = existing.find((c) => c.role === 'primary')?.email || investor.primaryEmail;
    const emailChanges = contacts
      .filter((c) => c.id !== undefined && byId.get(c.id!)!.email !== c.email)
      .map((c) => ({ name: c.name, from: byId.get(c.id!)!.email, to: c.email }));

    const keep = new Set(contacts.filter((c) => c.id !== undefined).map((c) => c.id));
    const removed = existing.filter((c) => !keep.has(c.id));
    for (const c of removed) await c.destroy({ transaction });
    for (const c of contacts.filter((x) => x.id !== undefined)) {
      await byId.get(c.id!)!.update({ name: c.name, email: c.email, role: c.role as any, categories: c.categories, updatedBy: actor.id }, { transaction });
    }
    for (const c of contacts.filter((x) => x.id === undefined)) {
      await InvestorNoticeContact.create({
        investorEntityId, name: c.name, email: c.email, role: c.role as any, categories: c.categories, createdBy: actor.id, updatedBy: actor.id,
      }, { transaction });
    }

    // The confirmation goes to where notices went before the change, so a hijacked login cannot
    // silently redirect them.
    if (emailChanges.length && confirmTo) {
      const email = renderSimpleEmail({
        subject: `Notice contact email changed for ${investor.name}`,
        paragraphs: [
          `The notice contact email addresses for ${investor.name} were changed on ${new Date().toISOString()} by ${actor.email || `user #${actor.id}`}:`,
          ...emailChanges.map((ch) => `${ch.name}: ${ch.from} -> ${ch.to}`),
          'If you did not expect this change, contact the fund administrator immediately.',
        ],
      });
      await enqueueEmail({
        recipientId: investorEntityId,
        recipientType: 'investor',
        toEmail: confirmTo,
        subject: email.subject,
        text: email.text,
        html: email.html,
        createdBy: actor.id,
        entityType: 'investor_notice_contacts',
        entityId: investorEntityId,
        metadata: { kind: 'notice_contact_email_changed', changes: emailChanges },
        priority: 'high',
        transaction,
      });
    }
  });
  return getNoticePreferences(investorEntityId);
}
