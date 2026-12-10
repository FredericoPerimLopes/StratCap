// Investor notices for capital calls and distributions: written on approval, reminders for
// unpaid calls, the PDF, and what the activity page shows about each investor's notice.
import { Op } from 'sequelize';
import sequelize from '../db/database';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import Commitment from '../models/Commitment';
import Fund from '../models/Fund';
import InvestorEntity from '../models/InvestorEntity';
import MailMessage from '../models/MailMessage';
import { AppError } from '../middleware/errorHandler';
import logger from '../utils/logger';
import mailer from './Mailer';
import templates from './NoticeTemplateService';
import { buildNoticeData, NoticeData, NoticeKind, NOTICE_LABELS, renderNotice, WIRE_FIELDS, wireInstructions } from './noticeContent';
import { noticeFilename, noticePdf } from './noticePdf';

type Allocation = CapitalAllocation | DistributionAllocation;

export interface ReminderReport {
  /** Allocations looked at. */
  total: number;
  sent: number;
  outboxed: number;
  failed: number;
  /** Handed to the mail server but not confirmed within the wait. */
  sending: number;
  noAddress: number;
  /** Paid or waived, so nothing to remind about. */
  skipped: number;
  message: string;
}

/** How long a reminder request waits for the mail server before answering with what it knows. */
const REMINDER_WAIT_MS = 8000;

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const reasonOf = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error');
const include = [
  { model: InvestorEntity, as: 'investorEntity' },
  { model: Commitment, as: 'commitment' },
];

class NoticeService {
  /**
   * Writes one notice per allocation of a just-approved call or distribution and starts sending
   * them in the background. Never throws: the approval is already saved, so each problem comes
   * back as a warning for the person who approved.
   */
  async queueForApproval(activity: CapitalActivity, approvedBy?: number): Promise<string[]> {
    const warnings: string[] = [];
    try {
      const kind: NoticeKind = activity.eventType === 'distribution' ? 'distribution' : 'capital_call';
      const { fund, allocations } = await this.load(activity);
      const template = await templates.resolve(fund.id, kind);
      const queued: number[] = [];
      const noAddress: string[] = [];
      const failures = new Map<string, number>();

      for (const allocation of allocations) {
        if (['waived', 'cancelled'].includes(allocation.status)) continue;
        try {
          const message = await this.write(kind, fund, activity, allocation, template, approvedBy);
          if (message.status === 'no_address') {
            noAddress.push((allocation as any).investorEntity?.name ?? `investor ${allocation.investorEntityId}`);
          } else {
            queued.push(message.id);
          }
        } catch (error) {
          logger.error(`Notice for allocation ${allocation.id} of ${activity.eventNumber} could not be written: ${reasonOf(error)}`);
          failures.set(reasonOf(error), (failures.get(reasonOf(error)) ?? 0) + 1);
        }
      }
      mailer.deliverLater(queued);

      if (queued.length && mailer.transportName() === 'outbox') {
        warnings.push(
          `Mail is not set up (no SMTP server is configured), so ${count(queued.length, 'investor notice')} ` +
            `${queued.length === 1 ? 'is' : 'are'} held in the outbox and ${queued.length === 1 ? 'was' : 'were'} not emailed`
        );
      }
      if (noAddress.length) {
        warnings.push(
          `${count(noAddress.length, 'investor notice')} not sent because the investor has no contact email: ${noAddress.join(', ')}`
        );
      }
      for (const [reason, n] of failures) {
        warnings.push(`${count(n, 'investor notice')} not sent: ${reason}`);
      }
      if (kind === 'capital_call' && wireInstructions(fund).length === 0) {
        warnings.push(`${fund.name} has no wire instructions on file, so the notices do not say where to pay`);
      }
    } catch (error) {
      logger.error(`Notices for ${activity.eventNumber} could not be written: ${reasonOf(error)}`);
      warnings.push(`Investor notices not sent: ${reasonOf(error)}`);
    }
    return warnings;
  }

  /**
   * Sends a payment reminder to every investor who still owes money on an approved capital
   * call, or only to the allocations named. Waits briefly for the mail server so the answer can
   * say what happened to each.
   */
  async sendReminders(activityId: number, sentBy?: number, allocationIds?: number[]): Promise<ReminderReport> {
    const activity = await this.activity(activityId);
    if (activity.eventType !== 'capital_call') {
      throw new AppError('Payment reminders are for capital calls', 400);
    }
    if (activity.status !== 'approved') {
      throw new AppError(
        `Capital call ${activity.eventNumber} is ${activity.status}. Reminders can only be sent while a call is approved and still being paid.`,
        400
      );
    }
    const { fund, allocations: all } = await this.load(activity);
    const allocations = allocationIds ? all.filter((allocation) => allocationIds.includes(allocation.id)) : all;
    if (allocationIds && allocations.length !== new Set(allocationIds).size) {
      throw new AppError('Allocation not found on this capital call', 404);
    }
    const template = await templates.resolve(fund.id, 'reminder');
    const report: ReminderReport = { total: allocations.length, sent: 0, outboxed: 0, failed: 0, sending: 0, noAddress: 0, skipped: 0, message: '' };
    const queued: number[] = [];

    for (const allocation of allocations) {
      const data = this.data('reminder', fund, activity, allocation);
      if (!data.outstandingValue.greaterThan(0)) {
        report.skipped += 1;
        continue;
      }
      const message = await this.write('reminder', fund, activity, allocation, template, sentBy);
      if (message.status === 'no_address') report.noAddress += 1;
      else queued.push(message.id);
    }

    const delivery = Promise.all(queued.map((id) => mailer.deliver(id).catch(() => undefined)));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([delivery, new Promise((resolve) => { timer = setTimeout(resolve, REMINDER_WAIT_MS); })]);
    if (timer) clearTimeout(timer);

    for (const message of queued.length ? await MailMessage.findAll({ attributes: ['id', 'status'], where: { id: queued } }) : []) {
      if (message.status === 'sent') report.sent += 1;
      else if (message.status === 'outboxed') report.outboxed += 1;
      else if (message.status === 'failed') report.failed += 1;
      else report.sending += 1;
    }

    const parts = [
      report.sent && `${count(report.sent, 'reminder')} sent`,
      report.outboxed && `${count(report.outboxed, 'reminder')} held in the outbox because mail is not set up`,
      report.sending && `${count(report.sending, 'reminder')} still sending`,
      report.failed && `${count(report.failed, 'reminder')} failed and will be retried`,
      report.noAddress && `${count(report.noAddress, 'investor')} skipped for having no contact email`,
      report.skipped && `${count(report.skipped, 'investor')} skipped as already paid or waived`,
    ].filter(Boolean);
    report.message = parts.length ? `${parts.join(', ')}.` : 'No investors on this call.';
    return report;
  }

  /** The reminder for a single allocation, refused when there is nothing left to pay. */
  async sendReminderFor(allocationId: number, sentBy?: number): Promise<ReminderReport> {
    const allocation = await CapitalAllocation.findByPk(allocationId);
    if (!allocation) {
      throw new AppError('Capital allocation not found', 404);
    }
    const report = await this.sendReminders(allocation.capitalActivityId, sentBy, [allocationId]);
    if (report.skipped) {
      throw new AppError('This allocation is paid or waived, so there is nothing to remind the investor about', 400);
    }
    return report;
  }

  /** What the activity page shows: each allocation's latest notice and reminders, and what would stop mail going out. */
  async forActivity(activityId: number) {
    const activity = await this.activity(activityId);
    const { fund, allocations } = await this.load(activity);
    const messages = await MailMessage.findAll({
      attributes: ['id', 'kind', 'status', 'toAddress', 'allocationId', 'sentAt', 'lastError', 'attempts', 'createdAt'],
      where: { capitalActivityId: activity.id, kind: { [Op.in]: ['capital_call', 'distribution', 'reminder'] } },
      order: [['id', 'DESC']],
    });
    const brief = (message?: MailMessage) =>
      message && {
        id: message.id,
        status: message.status,
        toAddress: message.toAddress,
        sentAt: message.sentAt,
        createdAt: message.createdAt,
        lastError: message.lastError,
      };
    return {
      activityId: activity.id,
      transport: mailer.transportName(),
      hasWireInstructions: wireInstructions(fund).length > 0,
      allocations: allocations.map((allocation) => {
        const own = messages.filter((message) => message.allocationId === allocation.id);
        const reminders = own.filter((message) => message.kind === 'reminder');
        return {
          allocationId: allocation.id,
          investorEntityId: allocation.investorEntityId,
          investor: (allocation as any).investorEntity?.name ?? null,
          email: String((allocation as any).investorEntity?.primaryEmail || '').trim() || null,
          notice: brief(own.find((message) => message.kind !== 'reminder')) ?? null,
          reminders: reminders.length,
          lastReminder: brief(reminders[0]) ?? null,
        };
      }),
    };
  }

  /** The notice PDF for one investor, drawn from the figures as they are now. */
  async pdf(activityId: number, allocationId: number, kind?: NoticeKind): Promise<{ filename: string; content: Buffer }> {
    const data = await this.dataFor(activityId, allocationId, kind);
    return { filename: noticeFilename(data), content: await noticePdf(data) };
  }

  /** A template merged with a real allocation, without sending anything. */
  async preview(input: { type: NoticeKind; subject?: string; body?: string; fundId?: number; activityId?: number; allocationId?: number }) {
    const eventType = input.type === 'distribution' ? 'distribution' : 'capital_call';
    const what = eventType === 'distribution' ? 'distribution' : 'capital call';
    const activity = input.activityId
      ? await this.activity(input.activityId)
      : await CapitalActivity.findOne({
          where: { eventType, ...(input.fundId ? { fundId: input.fundId } : {}) },
          order: [['eventDate', 'DESC'], ['id', 'DESC']],
        });
    if (!activity) {
      throw new AppError(`There is no ${what} ${input.fundId ? 'in this fund ' : ''}to preview with yet. Create one first.`, 400);
    }
    if (activity.eventType !== eventType) {
      throw new AppError(`A ${NOTICE_LABELS[input.type].toLowerCase()} is previewed with a ${what}`, 400);
    }
    const { fund, allocations } = await this.load(activity);
    const allocation = input.allocationId ? allocations.find((a) => a.id === input.allocationId) : allocations[0];
    if (!allocation) {
      throw new AppError(input.allocationId ? 'Allocation not found on this activity' : `${activity.eventNumber} has no investor allocations`, 400);
    }
    const stored = await templates.resolve(fund.id, input.type);
    const template = { subject: input.subject ?? stored.subject, body: input.body ?? stored.body };
    const data = this.data(input.type, fund, activity, allocation);
    return {
      ...renderNotice(template, data),
      to: data.investor.email,
      activity: { id: activity.id, eventNumber: activity.eventNumber, fundId: fund.id, fundName: fund.name },
      allocationId: allocation.id,
      allocations: allocations.map((a) => ({ id: a.id, investor: (a as any).investorEntity?.name ?? `Investor ${a.investorEntityId}` })),
    };
  }

  async getWireInstructions(fundId: number) {
    const fund = await Fund.findByPk(fundId);
    if (!fund) throw new AppError('Fund not found', 404);
    const stored = fund.settings?.wireInstructions;
    return { fundId: fund.id, fundName: fund.name, wireInstructions: typeof stored === 'string' ? { notes: stored } : stored ?? {} };
  }

  async setWireInstructions(fundId: number, input: Record<string, unknown>) {
    await sequelize.transaction(async (transaction) => {
      const fund = await Fund.findByPk(fundId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!fund) throw new AppError('Fund not found', 404);
      const cleaned = Object.fromEntries(
        WIRE_FIELDS.map((key) => [key, String(input[key] ?? '').trim()]).filter(([, value]) => value)
      );
      await fund.update({ settings: { ...(fund.settings ?? {}), wireInstructions: cleaned } }, { transaction });
    });
    return this.getWireInstructions(fundId);
  }

  private async activity(id: number): Promise<CapitalActivity> {
    const activity = await CapitalActivity.findByPk(id);
    if (!activity) throw new AppError('Capital activity not found', 404);
    return activity;
  }

  private async load(activity: CapitalActivity): Promise<{ fund: Fund; allocations: Allocation[] }> {
    const fund = await Fund.findByPk(activity.fundId);
    if (!fund) throw new AppError('Fund not found', 404);
    const where = { capitalActivityId: activity.id };
    const allocations: Allocation[] = activity.eventType === 'distribution'
      ? await DistributionAllocation.findAll({ where, include, order: [['id', 'ASC']] })
      : await CapitalAllocation.findAll({ where, include, order: [['id', 'ASC']] });
    return { fund, allocations };
  }

  private data(kind: NoticeKind, fund: Fund, activity: CapitalActivity, allocation: Allocation): NoticeData {
    const investor = (allocation as any).investorEntity;
    if (!investor) throw new AppError(`Allocation ${allocation.id} has no investor`, 400);
    return buildNoticeData({ kind, fund, activity, allocation, investor, commitment: (allocation as any).commitment });
  }

  private async dataFor(activityId: number, allocationId: number, kind?: NoticeKind): Promise<NoticeData> {
    const activity = await this.activity(activityId);
    if (activity.eventType !== 'capital_call' && activity.eventType !== 'distribution') {
      throw new AppError('Notices are for capital calls and distributions', 400);
    }
    const { fund, allocations } = await this.load(activity);
    const allocation = allocations.find((a) => a.id === allocationId);
    if (!allocation) throw new AppError('Allocation not found on this activity', 404);
    const natural: NoticeKind = activity.eventType === 'distribution' ? 'distribution' : 'capital_call';
    if (kind === 'reminder' && natural !== 'capital_call') {
      throw new AppError('Payment reminders are for capital calls', 400);
    }
    return this.data(kind === 'reminder' ? 'reminder' : natural, fund, activity, allocation);
  }

  private async write(
    kind: NoticeKind,
    fund: Fund,
    activity: CapitalActivity,
    allocation: Allocation,
    template: { subject: string; body: string; templateId?: number },
    createdBy?: number
  ): Promise<MailMessage> {
    const data = this.data(kind, fund, activity, allocation);
    const rendered = renderNotice(template, data);
    return mailer.queue({
      kind,
      to: data.investor.email,
      toName: data.investor.contact,
      ...rendered,
      attachments: [{ filename: noticeFilename(data), contentType: 'application/pdf', content: await noticePdf(data) }],
      fundId: fund.id,
      capitalActivityId: activity.id,
      allocationId: allocation.id,
      investorEntityId: data.investor.id,
      templateId: template.templateId,
      createdBy,
    });
  }
}

export default new NoticeService();
