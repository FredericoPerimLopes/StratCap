import CapitalActivity from '../../models/CapitalActivity';
import CapitalAllocation from '../../models/CapitalAllocation';
import DistributionAllocation from '../../models/DistributionAllocation';
import InvestorEntity from '../../models/InvestorEntity';
import Fund from '../../models/Fund';
import Commitment from '../../models/Commitment';
import NotificationQueue, { NotificationAttachmentRef } from '../../models/NotificationQueue';
import investorStatementService from '../InvestorStatementService';
import { AppError } from '../../middleware/errorHandler';
import logger from '../../utils/logger';
import { generateAttachmentKey, getStorage, getStorageFor } from '../storage';
import { renderCapitalCallNoticePdf } from './noticePdf';
import { renderActivityNoticeEmail, renderK1DeliveryEmail } from './templates';
import { deliveryState, enqueueEmail, findLiveByDedupeKey, serializeQueueItem } from './outbox';
// Importing the model also registers InvestorEntity.noticeContacts for the includes below.
import InvestorNoticeContact from '../../models/InvestorNoticeContact';
import { NoticeCategory, NoticeRecipient, resolveRecipients } from '../noticePreferences';

/**
 * Bulk LP mailings. The HTTP request only renders each PDF, stores it in object storage and writes
 * one outbox row per recipient; the notification worker sends them. Counts keep their P5 names:
 * `dispatched` now means "accepted for delivery" (queued) and equals `queued`.
 *
 * Recipients come from the investor's notice preferences (every contact opted in to the notice
 * category); an investor without contacts falls back to its primary email. The duplicate-send
 * guard is per recipient: the dedupe key ends with the recipient's email.
 */

export interface DispatchOptions {
  /** Enqueue again even for recipients that already have a live row for this notice. */
  force?: boolean;
}

type RecordStatus = 'queued' | 'already_queued' | 'skipped' | 'failed';

interface DispatchTally {
  queued: number;
  alreadyQueued: number;
  skipped: number;
  failed: number;
  records: any[];
}

const newTally = (): DispatchTally => ({ queued: 0, alreadyQueued: 0, skipped: 0, failed: 0, records: [] });

const summary = (t: DispatchTally) => ({
  status: 'queued' as const,
  queued: t.queued,
  alreadyQueued: t.alreadyQueued,
  dispatched: t.queued,
  skipped: t.skipped,
  failed: t.failed,
  records: t.records,
});

const dateOnly = (value: unknown): string | undefined =>
  value ? new Date(value as any).toISOString().split('T')[0] : undefined;

interface RecipientJob {
  dedupeKey: string;
  force?: boolean;
  entityType: string;
  entityId: number;
  investor: InvestorEntity;
  recipient: NoticeRecipient;
  createdBy: number;
  filename: string;
  metadata: Record<string, any>;
  renderPdf: () => Promise<Buffer>;
  renderEmail: () => { subject: string; text: string; html: string };
}

// A fresh object per use: Sequelize annotates include objects with their parent while building a query.
const noticeContactsInclude = () => ({ model: InvestorNoticeContact, as: 'noticeContacts', required: false });

/** One render per notice, shared by all of its recipients. */
const once = <T>(fn: () => Promise<T>): (() => Promise<T>) => {
  let p: Promise<T> | null = null;
  return () => {
    if (!p) p = fn();
    return p;
  };
};

const skipReason = (investor: any, category: NoticeCategory): string =>
  Array.isArray(investor?.noticeContacts) && investor.noticeContacts.length
    ? `No notice contact selected for ${category}`
    : 'Missing investor primaryEmail';

/** Render → store → enqueue for one recipient. Never throws; the outcome is a record. */
async function queueRecipient(job: RecipientJob): Promise<{ status: RecordStatus; record: Record<string, any> }> {
  const base = {
    investorId: job.investor.id,
    investorName: job.investor.name,
    email: job.recipient.email,
    recipientName: job.recipient.name,
    contactId: job.recipient.contactId,
    recipientSource: job.recipient.source,
  };
  if (!job.force) {
    const existing = await findLiveByDedupeKey(job.dedupeKey);
    if (existing) {
      return {
        status: 'already_queued',
        record: { ...base, status: 'already_queued', queueId: existing.id, deliveryState: deliveryState(existing) },
      };
    }
  }

  let stored: NotificationAttachmentRef | null = null;
  try {
    const pdf = await job.renderPdf();
    const storage = getStorage();
    const key = generateAttachmentKey(job.entityType, job.entityId, 'pdf');
    const info = await storage.put(key, pdf, { contentType: 'application/pdf' });
    stored = { storageDriver: storage.name, storageKey: key, filename: job.filename, contentType: 'application/pdf', size: info.size };

    const email = job.renderEmail();
    const { created, row } = await enqueueEmail({
      recipientId: job.investor.id,
      recipientType: 'investor',
      toEmail: job.recipient.email,
      subject: email.subject,
      text: email.text,
      html: email.html,
      attachments: [stored],
      createdBy: job.createdBy,
      entityType: job.entityType,
      entityId: job.entityId,
      metadata: { ...job.metadata, recipientEmail: job.recipient.email, contactId: job.recipient.contactId, recipientSource: job.recipient.source },
      dedupeKey: job.dedupeKey,
      force: job.force,
    });
    if (!created) {
      // Lost a race with a concurrent dispatch; that row already carries its own attachment.
      await getStorageFor(stored.storageDriver).delete(stored.storageKey).catch(() => undefined);
      return { status: 'already_queued', record: { ...base, status: 'already_queued', queueId: row.id, deliveryState: deliveryState(row) } };
    }
    return {
      status: 'queued',
      record: { ...base, status: 'queued', queueId: row.id, deliveryState: deliveryState(row), filename: job.filename },
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.error(`Dispatch for investor ${job.investor.id} to ${job.recipient.email} (${job.dedupeKey}) failed before enqueue: ${reason}`);
    if (stored) await getStorageFor(stored.storageDriver).delete(stored.storageKey).catch(() => undefined);
    return { status: 'failed', record: { ...base, status: 'failed', error: reason } };
  }
}

function tallyOutcome(t: DispatchTally, status: RecordStatus, record: Record<string, any>): void {
  if (status === 'queued') t.queued += 1;
  else if (status === 'already_queued') t.alreadyQueued += 1;
  else if (status === 'skipped') t.skipped += 1;
  else t.failed += 1;
  t.records.push(record);
}

/** Queue PDF notices for every investor allocation on a capital activity. */
export async function dispatchCapitalActivityNotices(activityId: number, createdBy: number, options: DispatchOptions = {}) {
  const activity = await CapitalActivity.findByPk(activityId, {
    include: [
      { model: Fund, as: 'fund' },
      {
        model: CapitalAllocation,
        as: 'capitalAllocations',
        include: [{ model: InvestorEntity, as: 'investorEntity', include: [noticeContactsInclude()] }, { model: Commitment, as: 'commitment' }],
      },
      {
        model: DistributionAllocation,
        as: 'distributionAllocations',
        include: [{ model: InvestorEntity, as: 'investorEntity', include: [noticeContactsInclude()] }, { model: Commitment, as: 'commitment' }],
      },
    ],
  });
  if (!activity) {
    throw new AppError('Capital activity not found', 404);
  }

  const fund = (activity as any).fund as Fund | undefined;
  const isDistribution = activity.eventType === 'distribution';
  const allocations: any[] = isDistribution
    ? (activity as any).distributionAllocations || []
    : (activity as any).capitalAllocations || [];
  const tally = newTally();
  const currency = fund?.currency || (activity as any).currency || 'USD';
  const eventDate = dateOnly(activity.eventDate)!;
  const dueDate = dateOnly(activity.dueDate);

  const category: NoticeCategory = isDistribution ? 'distribution' : activity.eventType === 'capital_call' ? 'capital_call' : 'general';

  for (const allocation of allocations) {
    const investor: InvestorEntity | undefined = allocation.investorEntity;
    const commitment: Commitment | undefined = allocation.commitment;
    const recipients = investor ? resolveRecipients(investor as any, category) : [];
    if (!investor || recipients.length === 0) {
      tallyOutcome(tally, 'skipped', {
        allocationId: allocation.id,
        investorId: allocation.investorEntityId,
        investorName: investor?.name || 'Unknown Investor',
        status: 'skipped',
        reason: skipReason(investor, category),
      });
      continue;
    }

    const amount = String(isDistribution ? allocation.netDistribution || allocation.totalDistribution : allocation.allocationAmount);
    const filename = `${(fund?.code || 'fund').toLowerCase()}-${activity.eventNumber}-inv-${investor.id}.pdf`;
    const renderPdf = once(() => renderCapitalCallNoticePdf({
      fundName: fund?.name || `Fund #${activity.fundId}`,
      fundCode: fund?.code || String(activity.fundId),
      currency,
      eventType: activity.eventType,
      eventNumber: activity.eventNumber,
      eventDate,
      dueDate,
      description: activity.description,
      totalAmount: String(activity.totalAmount),
      investorName: investor.legalName || investor.name,
      allocationAmount: amount,
      unfundedCommitment: commitment ? String(commitment.unfundedCommitment) : undefined,
    }));
    const log = { ...(allocation.notificationsSent || {}) };
    let logged = false;

    for (const recipient of recipients) {
      const { status, record } = await queueRecipient({
        dedupeKey: `capital_activity:${activity.id}:${activity.eventType}:${allocation.id}:${recipient.email.toLowerCase()}`,
        force: options.force,
        entityType: 'capital_activity',
        entityId: activity.id,
        investor,
        recipient,
        createdBy,
        filename,
        metadata: { activityId: activity.id, allocationId: allocation.id, eventNumber: activity.eventNumber, eventType: activity.eventType, category },
        renderPdf,
        renderEmail: () => renderActivityNoticeEmail({
          eventType: activity.eventType,
          fundName: fund?.name || 'the fund',
          fundCode: fund?.code || 'Fund',
          currency,
          eventNumber: activity.eventNumber,
          eventDate,
          dueDate,
          investorName: investor.name,
          amount,
          description: activity.description,
        }),
      });

      if (status === 'queued') {
        log[`dispatch_${Date.now()}_${record.queueId}`] = {
          queuedAt: new Date().toISOString(),
          recipient: recipient.email,
          queueId: record.queueId,
          status: 'queued',
          filename,
        };
        logged = true;
      }
      tallyOutcome(tally, status, { allocationId: allocation.id, ...record });
    }
    if (logged) await allocation.update({ notificationsSent: log });
  }

  return { activityId: activity.id, ...summary(tally) };
}

/** Queue Schedule K-1 PDFs for the active investors in a fund. */
export async function dispatchFundK1Packages(fundId: number, taxYear: number, createdBy: number, options: DispatchOptions = {}) {
  const fund = await Fund.findByPk(fundId);
  if (!fund) {
    throw new AppError('Fund not found', 404);
  }
  const commitments = await Commitment.findAll({
    where: { fundId, status: ['active', 'pending'] },
    include: [{ model: InvestorEntity, as: 'investorEntity', include: [noticeContactsInclude()] }],
  });

  const seenInvestors = new Set<number>();
  const tally = newTally();
  for (const c of commitments) {
    const investor = (c as any).investorEntity as InvestorEntity | undefined;
    if (!investor || seenInvestors.has(investor.id)) continue;
    seenInvestors.add(investor.id);

    const recipients = resolveRecipients(investor as any, 'tax_k1');
    if (recipients.length === 0) {
      tallyOutcome(tally, 'skipped', {
        investorId: investor.id,
        investorName: investor.name,
        status: 'skipped',
        reason: skipReason(investor, 'tax_k1'),
      });
      continue;
    }

    const renderPdf = once(async () => {
      const k1 = await investorStatementService.generateScheduleK1Package(investor.id, fundId, taxYear);
      return investorStatementService.renderScheduleK1Pdf(k1);
    });
    for (const recipient of recipients) {
      const { status, record } = await queueRecipient({
        dedupeKey: `schedule_k1:${fund.id}:${taxYear}:${investor.id}:${recipient.email.toLowerCase()}`,
        force: options.force,
        entityType: 'schedule_k1',
        entityId: fund.id,
        investor,
        recipient,
        createdBy,
        filename: `k1-${fund.code.toLowerCase()}-${taxYear}-inv-${investor.id}.pdf`,
        metadata: { fundId: fund.id, fundCode: fund.code, investorId: investor.id, taxYear, category: 'tax_k1' },
        renderPdf,
        renderEmail: () => renderK1DeliveryEmail({ fundName: fund.name, fundCode: fund.code, taxYear, investorName: investor.name }),
      });
      tallyOutcome(tally, status, record);
    }
  }

  return { fundId: fund.id, fundCode: fund.code, taxYear, ...summary(tally) };
}

/** Audit history of queued / sent notices and K-1 emails, with their delivery state. */
export async function getDispatchHistory(filters?: { entityType?: string; entityId?: number; limit?: number }) {
  const where: Record<string, any> = { type: 'email' };
  if (filters?.entityType) where.entityType = filters.entityType;
  if (filters?.entityId) where.entityId = filters.entityId;
  const rows = await NotificationQueue.findAll({
    where,
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: Math.min(200, Math.max(1, Number(filters?.limit || 50))),
  });
  return rows.map(serializeQueueItem);
}
