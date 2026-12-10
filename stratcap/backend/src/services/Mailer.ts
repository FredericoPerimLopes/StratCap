// Sends email. Every message is saved first, then handed to a transport: SMTP when it is
// configured, otherwise the outbox, which keeps the message in the database and sends nothing.
import nodemailer, { Transporter } from 'nodemailer';
import { Op, Transaction as DbTransaction } from 'sequelize';
import MailMessage, { MailKind } from '../models/MailMessage';
import MailAttachment from '../models/MailAttachment';
import logger from '../utils/logger';

export interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

export interface NewAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface NewMail {
  kind: MailKind;
  /** Without an address the message is saved as `no_address` and never attempted. */
  to?: string | null;
  toName?: string | null;
  subject: string;
  html: string;
  text: string;
  attachments?: NewAttachment[];
  sensitive?: boolean;
  fundId?: number;
  capitalActivityId?: number;
  allocationId?: number;
  investorEntityId?: number;
  userId?: number;
  templateId?: number;
  resendOfId?: number;
  createdBy?: number;
}

/** Automatic attempts before a failed message is left for a person to resend. */
export const MAX_ATTEMPTS = 4;
/** Minutes to wait before the second, third and fourth attempt. */
const RETRY_AFTER_MINUTES = [1, 5, 30];
const STALE_QUEUED_MS = 2 * 60_000;
const STALE_SENDING_MS = 15 * 60_000;
const REMOVED_AFTER_SENDING = 'The content of this message was removed after it was sent, because it carried a sign-in link.';

const yes = (value?: string) => /^(1|true|yes|on)$/i.test((value || '').trim());

/** SMTP settings from the environment, or null when SMTP_HOST is not set and mail goes to the outbox. */
export const smtpSettings = (): SmtpSettings | null => {
  const host = (process.env.SMTP_HOST || '').trim();
  if (!host) {
    return null;
  }
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = (process.env.SMTP_USER || '').trim() || undefined;
  return {
    host,
    port,
    secure: process.env.SMTP_SECURE ? yes(process.env.SMTP_SECURE) : port === 465,
    user,
    pass: process.env.SMTP_PASS || undefined,
    from: (process.env.SMTP_FROM || process.env.EMAIL_FROM || user || 'noreply@stratcap.local').trim(),
  };
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

class Mailer {
  private smtp?: { key: string; transporter: Transporter };
  private inFlight = new Set<Promise<unknown>>();
  private timer?: NodeJS.Timeout;

  /** Which transport a message queued now would use. */
  transportName(): 'smtp' | 'outbox' {
    return smtpSettings() ? 'smtp' : 'outbox';
  }

  /** Saves a message. Pass the business transaction to make the message part of it. */
  async queue(mail: NewMail, transaction?: DbTransaction): Promise<MailMessage> {
    const to = (mail.to || '').trim() || null;
    const message = await MailMessage.create(
      {
        kind: mail.kind,
        status: to ? 'queued' : 'no_address',
        toAddress: to,
        toName: mail.toName || null,
        subject: mail.subject.replace(/\s+/g, ' ').trim().slice(0, 500),
        html: mail.html,
        text: mail.text,
        sensitive: Boolean(mail.sensitive),
        fundId: mail.fundId,
        capitalActivityId: mail.capitalActivityId,
        allocationId: mail.allocationId,
        investorEntityId: mail.investorEntityId,
        userId: mail.userId,
        templateId: mail.templateId,
        resendOfId: mail.resendOfId,
        createdBy: mail.createdBy,
      },
      { transaction }
    );
    for (const attachment of mail.attachments ?? []) {
      await MailAttachment.create(
        {
          mailMessageId: message.id,
          filename: attachment.filename,
          contentType: attachment.contentType,
          size: attachment.content.length,
          content: attachment.content,
        },
        { transaction }
      );
    }
    return message;
  }

  /**
   * Hands one saved message to the transport and records what happened. Never throws for a
   * mail fault: the answer is the message with its new status. A message another caller is
   * already sending, or one with no address, comes back unchanged.
   */
  async deliver(id: number): Promise<MailMessage> {
    // Claiming with a conditional update keeps two callers from sending the same message.
    const [claimed] = await MailMessage.update(
      { status: 'sending' },
      { where: { id, status: { [Op.in]: ['queued', 'failed', 'outboxed'] }, toAddress: { [Op.ne]: null } } }
    );
    const message = await MailMessage.findByPk(id);
    if (!message) {
      throw new Error(`Mail message ${id} not found`);
    }
    if (!claimed) {
      return message;
    }

    const settings = smtpSettings();
    if (!settings) {
      await message.update({ status: 'outboxed', transport: 'outbox', lastError: null, nextAttemptAt: null });
      logger.info(
        `Mail held in outbox (SMTP is not configured): #${message.id} ${message.kind} to ${message.toAddress}, "${message.subject}"`
      );
      return message;
    }

    const attempts = message.attempts + 1;
    try {
      const attachments = await MailAttachment.findAll({ where: { mailMessageId: message.id }, order: [['id', 'ASC']] });
      const info = await this.transporter(settings).sendMail({
        from: settings.from,
        to: message.toName ? { name: message.toName, address: message.toAddress as string } : (message.toAddress as string),
        subject: message.subject,
        html: message.html,
        text: message.text,
        attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
      });
      await message.update({
        status: 'sent',
        transport: 'smtp',
        attempts,
        sentAt: new Date(),
        providerMessageId: info?.messageId ?? null,
        lastError: null,
        nextAttemptAt: null,
        ...(message.sensitive ? { html: `<p>${REMOVED_AFTER_SENDING}</p>`, text: REMOVED_AFTER_SENDING } : {}),
      });
      logger.info(`Mail sent: #${message.id} ${message.kind} to ${message.toAddress}`);
    } catch (error) {
      const wait = RETRY_AFTER_MINUTES[attempts - 1];
      await message.update({
        status: 'failed',
        transport: 'smtp',
        attempts,
        lastError: errorText(error).slice(0, 2000),
        nextAttemptAt: attempts < MAX_ATTEMPTS && wait ? new Date(Date.now() + wait * 60_000) : null,
      });
      logger.warn(`Mail failed: #${message.id} ${message.kind} to ${message.toAddress} (attempt ${attempts}): ${errorText(error)}`);
    }
    return message;
  }

  /** Sends in the background, so the caller's reply does not wait for the mail server. */
  deliverLater(ids: number[]): void {
    if (ids.length === 0) {
      return;
    }
    const work = (async () => {
      for (const id of ids) {
        try {
          await this.deliver(id);
        } catch (error) {
          logger.error(`Mail delivery error for message ${id}: ${errorText(error)}`);
        }
      }
    })();
    this.inFlight.add(work);
    work.finally(() => this.inFlight.delete(work));
  }

  /** Resolves once everything handed to `deliverLater` has been attempted. */
  async settled(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  /**
   * Retries failed messages whose wait is over, and picks up messages a stopped process left
   * queued or half-sent. Returns how many it attempted.
   */
  async retryDue(now = new Date()): Promise<number> {
    const due = await MailMessage.findAll({
      attributes: ['id', 'status'],
      where: {
        [Op.or]: [
          { status: 'failed', attempts: { [Op.lt]: MAX_ATTEMPTS }, nextAttemptAt: { [Op.lte]: now } },
          { status: 'queued', updatedAt: { [Op.lt]: new Date(now.getTime() - STALE_QUEUED_MS) } },
          { status: 'sending', updatedAt: { [Op.lt]: new Date(now.getTime() - STALE_SENDING_MS) } },
        ],
      },
      order: [['id', 'ASC']],
      limit: 100,
    });
    for (const message of due) {
      if (message.status === 'sending') {
        await MailMessage.update({ status: 'queued' }, { where: { id: message.id, status: 'sending' } });
      }
      await this.deliver(message.id);
    }
    return due.length;
  }

  /** Starts the once-a-minute retry sweep. The API process calls this; tests and scripts do not. */
  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      this.retryDue().catch((error) => logger.error(`Mail retry sweep failed: ${errorText(error)}`));
    }, 60_000);
    this.timer.unref();
  }

  private transporter(settings: SmtpSettings): Transporter {
    const key = JSON.stringify(settings);
    if (this.smtp?.key !== key) {
      this.smtp = {
        key,
        transporter: nodemailer.createTransport({
          host: settings.host,
          port: settings.port,
          secure: settings.secure,
          auth: settings.user ? { user: settings.user, pass: settings.pass || '' } : undefined,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 20_000,
        }),
      };
    }
    return this.smtp.transporter;
  }
}

export default new Mailer();
