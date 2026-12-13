import NotificationQueue from '../../models/NotificationQueue';
import { createMailTransporter, mailFrom } from './mailer';

export interface DirectEmailParams {
  recipientId: number;
  recipientType?: 'user' | 'investor' | 'group';
  toEmail: string;
  subject: string;
  textBody: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
  createdBy: number;
  entityType?: string;
  entityId?: number;
  metadata?: Record<string, any>;
}

/**
 * Persist a NotificationQueue entry and send the email inline (with optional PDF attachments).
 * The row is created already 'processing' under an inline lease, so the outbox worker never picks
 * it up and sends it a second time.
 */
export async function sendEmailNowWithLog(params: DirectEmailParams) {
  const queueItem = await NotificationQueue.createEmailNotification(
    params.recipientId,
    params.recipientType || 'investor',
    params.toEmail,
    params.subject,
    params.textBody,
    params.createdBy,
    {
      priority: 'high',
      entityType: params.entityType,
      entityId: params.entityId,
      metadata: params.metadata,
      inlineSend: true,
    }
  );

  const { transporter, transportMode } = createMailTransporter();
  try {
    const info: any = await transporter.sendMail({
      from: mailFrom(),
      to: params.toEmail,
      subject: params.subject,
      text: params.textBody,
      attachments: params.attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
      })),
    });

    await queueItem.update({
      status: 'sent',
      sentAt: new Date(),
      lockedAt: null,
      lockedBy: null,
      metadata: {
        ...(queueItem.metadata || {}),
        transportMode,
        messageId: info?.messageId || null,
        attachmentFilenames: params.attachments?.map((a) => a.filename) || [],
      },
    });

    return {
      queueId: queueItem.id,
      status: 'sent' as const,
      transportMode,
      messageId: info?.messageId || null,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await queueItem.markAsFailed(reason);
    return {
      queueId: queueItem.id,
      status: 'failed' as const,
      transportMode,
      error: reason,
    };
  }
}
