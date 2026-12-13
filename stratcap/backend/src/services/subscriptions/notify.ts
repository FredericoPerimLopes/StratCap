import User from '../../models/User';
import SubscriptionApplication from '../../models/SubscriptionApplication';
import logger from '../../utils/logger';
import { enqueueEmail } from '../notifications/outbox';
import { escapeHtml } from '../notifications/templates';

export const frontendBaseUrl = (): string => (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');

export interface SimpleEmail {
  subject: string;
  paragraphs: string[];
  link?: { label: string; url: string };
}

export function renderSimpleEmail(email: SimpleEmail): { subject: string; text: string; html: string } {
  const subject = email.subject.replace(/[\r\n]+/g, ' ').trim().slice(0, 250);
  const text = [...email.paragraphs, ...(email.link ? [`${email.link.label}: ${email.link.url}`] : []), '', 'StratCap Fund Administration']
    .join('\n\n');
  const html = '<!DOCTYPE html><html><head><meta charset="utf-8"></head>'
    + '<body style="font-family:Helvetica,Arial,sans-serif;font-size:14px;color:#222;line-height:1.45">'
    + email.paragraphs.map((p) => `<p style="margin:0 0 12px">${escapeHtml(p)}</p>`).join('')
    + (email.link ? `<p><a href="${escapeHtml(email.link.url)}">${escapeHtml(email.link.label)}</a></p>` : '')
    + '<p style="margin:16px 0 0;color:#555">StratCap Fund Administration</p></body></html>';
  return { subject, text, html };
}

export async function queueEmail(params: {
  toEmail: string;
  recipientId: number;
  recipientType: 'user' | 'investor';
  email: SimpleEmail;
  createdBy: number;
  entityId: number;
  kind: string;
  dedupeKey?: string;
}): Promise<void> {
  const rendered = renderSimpleEmail(params.email);
  await enqueueEmail({
    recipientId: params.recipientId,
    recipientType: params.recipientType,
    toEmail: params.toEmail,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    createdBy: params.createdBy,
    entityType: 'subscription_application',
    entityId: params.entityId,
    metadata: { kind: params.kind },
    dedupeKey: params.dedupeKey,
    priority: 'medium',
  });
}

/**
 * Status emails to the investor's portal users. Failures are logged, never thrown: the state
 * change already happened and the application page shows it.
 */
export async function notifyInvestorUsers(
  app: SubscriptionApplication,
  kind: 'opened' | 'changes_requested' | 'approved' | 'countersigned' | 'rejected',
  createdBy: number,
  fundName: string,
  comment?: string | null,
): Promise<void> {
  try {
    const users = await User.findAll({ where: { investorEntityId: app.investorEntityId, isActive: true } });
    const link = { label: 'Open the subscription in the investor portal', url: `${frontendBaseUrl()}/lp-portal?tab=subscriptions&application=${app.id}` };
    const copy: Record<typeof kind, SimpleEmail> = {
      opened: { subject: `Subscription to ${fundName}`, paragraphs: [`A subscription application for ${fundName} has been opened for you.`], link },
      changes_requested: {
        subject: `Changes requested: subscription to ${fundName}`,
        paragraphs: [`The fund administrator asked for changes to your subscription application for ${fundName}.`, ...(comment ? [`Comment: ${comment}`] : [])],
        link,
      },
      approved: { subject: `Ready to sign: subscription to ${fundName}`, paragraphs: [`Your subscription application for ${fundName} was approved and is ready for your signature.`], link },
      countersigned: { subject: `Executed: subscription to ${fundName}`, paragraphs: [`Your subscription to ${fundName} was countersigned. The executed agreement is in your investor portal.`], link },
      rejected: {
        subject: `Subscription to ${fundName} declined`,
        paragraphs: [`Your subscription application for ${fundName} was declined.`, ...(comment ? [`Reason: ${comment}`] : [])],
        link,
      },
    };
    for (const user of users) {
      // Invited users that have not set a password yet get the invitation email instead.
      if (kind === 'opened' && Number(user.id) === Number(app.invitedUserId)) continue;
      await queueEmail({
        toEmail: user.email,
        recipientId: user.id,
        recipientType: 'user',
        email: copy[kind],
        createdBy,
        entityId: app.id,
        kind: `subscription_${kind}`,
      });
    }
  } catch (err) {
    logger.error(`Subscription ${app.id}: could not queue ${kind} email: ${(err as Error).message}`);
  }
}
