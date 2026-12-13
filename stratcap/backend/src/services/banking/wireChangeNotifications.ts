import { Transaction } from 'sequelize';
import sequelize from '../../db/database';
import logger from '../../utils/logger';
import { enqueueEmail } from '../notifications/outbox';
import { escapeHtml } from '../notifications/templates';
import type { ContactOnFile } from '../../models/WireChangeRequest';

export type WireChangeNoticeKind = 'requested' | 'activated' | 'rejected';

export interface WireChangeNotice {
  requestId: number;
  investorEntityId: number;
  investorName: string;
  currency: string;
  bankName: string;
  accountMasked: string | null;
  contacts: ContactOnFile[];
  actorId: number;
  coolingOffUntil?: string | null;
}

const SUBJECTS: Record<WireChangeNoticeKind, string> = {
  requested: 'Request to change your payment instructions',
  activated: 'Your payment instructions have been changed',
  rejected: 'Request to change your payment instructions was declined',
};

function body(kind: WireChangeNoticeKind, n: WireChangeNotice): string[] {
  const account = `${n.bankName}${n.accountMasked ? ` (${n.accountMasked})` : ''}`;
  const lines = [`Dear ${n.investorName},`];
  if (kind === 'requested') {
    lines.push(`We received a request to change your ${n.currency} payment instructions to ${account}.`);
    lines.push('Before anything changes we will call you on a telephone number we already hold for you.');
  } else if (kind === 'activated') {
    lines.push(`Your ${n.currency} payment instructions now point to ${account}.`);
    if (n.coolingOffUntil) lines.push(`For your protection no payment will be sent to this account before ${n.coolingOffUntil}.`);
  } else {
    lines.push(`A request to change your ${n.currency} payment instructions to ${account} was declined. Your existing instructions are unchanged.`);
  }
  lines.push('If you did not ask for this, contact us immediately using the telephone number you have on file for us. Do not reply to this email and do not use contact details given in it.');
  return lines;
}

/**
 * Notify every email contact that was on file before the change (snapshotted with the request),
 * so a compromised login or a changed email address cannot silence the warning. Never throws:
 * a notification problem must not undo or block the change control itself.
 */
export async function notifyWireChange(kind: WireChangeNoticeKind, notice: WireChangeNotice, transaction?: Transaction): Promise<number> {
  const emails = [...new Set(notice.contacts.filter((c) => c.kind === 'email').map((c) => c.value.toLowerCase()))];
  const lines = body(kind, notice);
  let queued = 0;
  for (const email of emails) {
    try {
      // Savepoint: a failed insert must not abort the caller's transaction.
      const enqueue = (sp?: Transaction) => enqueueEmail({
        recipientId: notice.investorEntityId,
        recipientType: 'investor',
        toEmail: email,
        subject: SUBJECTS[kind],
        text: `${lines.join('\n\n')}\n\nStratCap Operations`,
        html: `<!DOCTYPE html><html><body style="font-family:Helvetica,Arial,sans-serif;font-size:14px">${lines
          .map((l) => `<p>${escapeHtml(l)}</p>`)
          .join('')}<p>StratCap Operations</p></body></html>`,
        createdBy: notice.actorId,
        entityType: 'wire_change_request',
        entityId: notice.requestId,
        priority: 'urgent',
        dedupeKey: `wire_change:${notice.requestId}:${kind}:${email}`,
        metadata: { kind, wireChangeRequestId: notice.requestId },
        transaction: sp,
      });
      const result = transaction ? await sequelize.transaction({ transaction }, (sp) => enqueue(sp)) : await enqueue();
      if (result.created) queued += 1;
    } catch (error) {
      logger.error('Wire change notification could not be queued', {
        wireChangeRequestId: notice.requestId,
        kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (!emails.length) {
    logger.warn('Wire change has no email contact on file to notify', { wireChangeRequestId: notice.requestId, kind });
  }
  return queued;
}
