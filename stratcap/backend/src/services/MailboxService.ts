// The Outbox / Sent mail screen: what was sent, held or failed, and sending a message again.
import { Op, WhereOptions } from 'sequelize';
import MailMessage, { MailKind, MailStatus } from '../models/MailMessage';
import MailAttachment from '../models/MailAttachment';
import CapitalActivity from '../models/CapitalActivity';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import User from '../models/User';
import { AppError } from '../middleware/errorHandler';
import mailer, { smtpSettings } from './Mailer';

export interface Viewer {
  id?: number;
  role?: string;
}

const NOT_SET_UP = 'Mail is not set up (no SMTP server is configured), so messages stay in the outbox.';
const attachmentFields = ['id', 'filename', 'contentType', 'size'];
const links = [
  { model: Fund, as: 'fund', attributes: ['id', 'name', 'code'] },
  { model: CapitalActivity, as: 'capitalActivity', attributes: ['id', 'eventNumber', 'eventType'] },
  { model: InvestorEntity, as: 'investorEntity', attributes: ['id', 'name'] },
];

// Messages that carry a sign-in link are for admins only.
const visibleTo = (viewer: Viewer): WhereOptions => (viewer.role === 'admin' ? {} : { sensitive: false });

class MailboxService {
  status() {
    const smtp = smtpSettings();
    return smtp
      ? { transport: 'smtp' as const, host: smtp.host, port: smtp.port, from: smtp.from }
      : { transport: 'outbox' as const, note: NOT_SET_UP };
  }

  async list(viewer: Viewer, filter: { status?: MailStatus; kind?: MailKind; capitalActivityId?: number; page?: number; limit?: number }) {
    const limit = filter.limit ?? 50;
    const page = filter.page ?? 1;
    const where: WhereOptions = {
      ...visibleTo(viewer),
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(filter.capitalActivityId ? { capitalActivityId: filter.capitalActivityId } : {}),
    };
    const { rows, count } = await MailMessage.findAndCountAll({
      where,
      attributes: { exclude: ['html', 'text'] },
      include: links,
      order: [['id', 'DESC']],
      limit,
      offset: (page - 1) * limit,
    });
    const totals = (await MailMessage.count({ where: visibleTo(viewer), group: ['status'] })) as unknown as Array<{ status: string; count: number }>;
    return {
      messages: rows,
      pagination: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
      counts: Object.fromEntries(totals.map((row) => [row.status, Number(row.count)])),
      ...this.status(),
    };
  }

  async get(viewer: Viewer, id: number): Promise<MailMessage> {
    const message = await MailMessage.findOne({
      where: { id, ...visibleTo(viewer) },
      include: [...links, { model: MailAttachment, as: 'attachments', attributes: attachmentFields }],
    });
    if (!message) throw new AppError('Message not found', 404);
    return message;
  }

  async attachment(viewer: Viewer, id: number, attachmentId: number): Promise<MailAttachment> {
    await this.get(viewer, id);
    const attachment = await MailAttachment.findOne({ where: { id: attachmentId, mailMessageId: id } });
    if (!attachment) throw new AppError('Attachment not found', 404);
    return attachment;
  }

  /**
   * Sends a message again, to the address now on file for its investor or user. A message that
   * was already sent is copied, so the record of the first send stays as it was.
   */
  async resend(viewer: Viewer, id: number): Promise<{ message: MailMessage; note: string }> {
    const original = await this.get(viewer, id);
    if (original.status === 'sending') {
      throw new AppError('This message is being sent right now', 409);
    }
    if (original.sensitive && original.status === 'sent') {
      throw new AppError('This message carried a sign-in link and its content was removed after sending. Ask the user to request a new link.', 400);
    }
    const current = await this.currentAddress(original);
    const to = current?.address || original.toAddress;
    if (!to) {
      throw new AppError(
        `${current?.name ?? 'The recipient'} still has no contact email. Add one on the investor page, then resend.`,
        400
      );
    }

    let target = original;
    if (original.status === 'sent') {
      const attachments = await MailAttachment.findAll({ where: { mailMessageId: original.id }, order: [['id', 'ASC']] });
      target = await mailer.queue({
        kind: original.kind,
        to,
        toName: original.toName,
        subject: original.subject,
        html: original.html,
        text: original.text,
        attachments: attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })),
        fundId: original.fundId ?? undefined,
        capitalActivityId: original.capitalActivityId ?? undefined,
        allocationId: original.allocationId ?? undefined,
        investorEntityId: original.investorEntityId ?? undefined,
        userId: original.userId ?? undefined,
        templateId: original.templateId ?? undefined,
        resendOfId: original.id,
        createdBy: viewer.id,
      });
    } else {
      await MailMessage.update(
        { toAddress: to, status: 'queued' },
        { where: { id: original.id, status: { [Op.in]: ['queued', 'failed', 'outboxed', 'no_address'] } } }
      );
    }
    await mailer.deliver(target.id);
    const message = await this.get(viewer, target.id);
    const note =
      message.status === 'sent' ? `Sent to ${message.toAddress}.`
      : message.status === 'outboxed' ? `${NOT_SET_UP} The message is held for ${message.toAddress}.`
      : message.status === 'failed' ? `The mail server refused the message: ${message.lastError}`
      : 'The message is being sent.';
    return { message, note };
  }

  /** Sends everything held in the outbox, once an SMTP server has been configured. */
  async sendHeld(viewer: Viewer): Promise<{ queued: number }> {
    if (!smtpSettings()) {
      throw new AppError(NOT_SET_UP, 400);
    }
    const held = await MailMessage.findAll({ attributes: ['id'], where: { status: 'outboxed', ...visibleTo(viewer) }, order: [['id', 'ASC']] });
    mailer.deliverLater(held.map((message) => message.id));
    return { queued: held.length };
  }

  private async currentAddress(message: MailMessage): Promise<{ name: string; address: string | null } | null> {
    if (message.investorEntityId) {
      const investor = await InvestorEntity.findByPk(message.investorEntityId, { attributes: ['name', 'primaryEmail'] });
      return investor ? { name: investor.name, address: String(investor.primaryEmail || '').trim() || null } : null;
    }
    if (message.userId) {
      const user = await User.findByPk(message.userId, { attributes: ['email'] });
      return user ? { name: user.email, address: user.email } : null;
    }
    return null;
  }
}

export default new MailboxService();
