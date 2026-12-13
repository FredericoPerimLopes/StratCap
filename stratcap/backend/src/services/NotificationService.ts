import nodemailer from 'nodemailer';
import PDFDocument from 'pdfkit';
import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import NotificationTemplate from '../models/NotificationTemplate';
import NotificationQueue from '../models/NotificationQueue';
import InvestorEntity from '../models/InvestorEntity';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import investorStatementService from './InvestorStatementService';
import { AppError } from '../middleware/errorHandler';

export interface NotificationRecipient {
  email: string;
  name: string;
  type: 'primary' | 'secondary' | 'cc' | 'bcc';
}

export interface NotificationData {
  subject: string;
  body: string;
  recipients: NotificationRecipient[];
  attachments?: Array<{
    filename: string;
    content: Buffer;
    contentType: string;
  }>;
  metadata: Record<string, any>;
}

export interface TemplateVariables {
  fund: {
    name: string;
    code: string;
    currency: string;
  };
  investor: {
    name: string;
    legalName: string;
    primaryContact?: string;
    primaryEmail?: string;
  };
  capitalActivity: {
    eventType: string;
    eventNumber: string;
    eventDate: string;
    dueDate?: string;
    description: string;
    totalAmount: string;
  };
  allocation: {
    amount: string;
    percentageOfCommitment: string;
    percentageOfTotal: string;
    dueDate?: string;
  };
  commitment: {
    commitmentAmount: string;
    capitalCalled: string;
    capitalReturned: string;
    unfundedCommitment: string;
  };
}

class NotificationService {
  /**
   * Whether an active template of this type exists, so callers can skip sending instead of failing
   */
  async hasActiveTemplate(type: 'capital_call' | 'distribution'): Promise<boolean> {
    const count = await NotificationTemplate.count({ where: { type, isActive: true } });
    return count > 0;
  }

  /**
   * Send capital call notification to investor
   */
  async sendCapitalCallNotification(
    allocation: CapitalAllocation,
    capitalActivity: CapitalActivity
  ): Promise<void> {
    // Get the default capital call template
    const template = await NotificationTemplate.findOne({
      where: {
        type: 'capital_call',
        isActive: true,
      },
      order: [['version', 'DESC']],
    });

    if (!template) {
      throw new Error('No active capital call notification template found');
    }

    // Load related data
    const [fund, investorEntity, commitment] = await Promise.all([
      Fund.findByPk(allocation.fundId),
      InvestorEntity.findByPk(allocation.investorEntityId),
      require('../models/Commitment').default.findByPk(allocation.commitmentId),
    ]);

    if (!fund || !investorEntity || !commitment) {
      throw new Error('Required data not found for notification');
    }

    // Prepare template variables
    const variables = this.prepareTemplateVariables(
      fund,
      investorEntity,
      capitalActivity,
      commitment,
      {
        amount: allocation.allocationAmount,
        percentageOfCommitment: allocation.percentageOfCommitment,
        percentageOfTotal: allocation.percentageOfTotal,
        dueDate: allocation.dueDate?.toISOString().split('T')[0],
      }
    );

    // Generate notification content
    const notificationData = await this.generateNotificationContent(
      template,
      variables,
      investorEntity
    );

    // Send notification (implementation would integrate with email service)
    await this.sendNotification(notificationData);

    // Log notification in allocation
    const notificationLog = {
      sentAt: new Date().toISOString(),
      templateId: template.id,
      templateVersion: template.version,
      recipient: investorEntity.primaryEmail,
      subject: notificationData.subject,
      type: 'capital_call',
    };

    const notifications = allocation.notificationsSent || {};
    notifications[`capital_call_${Date.now()}`] = notificationLog;

    await allocation.update({
      notificationsSent: notifications,
    });
  }

  /**
   * Send distribution notification to investor
   */
  async sendDistributionNotification(
    allocation: DistributionAllocation,
    capitalActivity: CapitalActivity
  ): Promise<void> {
    // Get the default distribution template
    const template = await NotificationTemplate.findOne({
      where: {
        type: 'distribution',
        isActive: true,
      },
      order: [['version', 'DESC']],
    });

    if (!template) {
      throw new Error('No active distribution notification template found');
    }

    // Load related data
    const [fund, investorEntity, commitment] = await Promise.all([
      Fund.findByPk(allocation.fundId),
      InvestorEntity.findByPk(allocation.investorEntityId),
      require('../models/Commitment').default.findByPk(allocation.commitmentId),
    ]);

    if (!fund || !investorEntity || !commitment) {
      throw new Error('Required data not found for notification');
    }

    // Prepare template variables with distribution-specific data
    const variables = this.prepareTemplateVariables(
      fund,
      investorEntity,
      capitalActivity,
      commitment,
      {
        amount: allocation.totalDistribution,
        returnOfCapital: allocation.returnOfCapital,
        gain: allocation.gain,
        carriedInterest: allocation.carriedInterest,
        managementFees: allocation.managementFees,
        expenses: allocation.expenses,
        netDistribution: allocation.netDistribution,
        percentageOfTotal: allocation.percentageOfTotal,
      }
    );

    // Generate notification content
    const notificationData = await this.generateNotificationContent(
      template,
      variables,
      investorEntity
    );

    // Send notification
    await this.sendNotification(notificationData);

    // Log notification in allocation
    const notificationLog = {
      sentAt: new Date().toISOString(),
      templateId: template.id,
      templateVersion: template.version,
      recipient: investorEntity.primaryEmail,
      subject: notificationData.subject,
      type: 'distribution',
    };

    const notifications = allocation.notificationsSent || {};
    notifications[`distribution_${Date.now()}`] = notificationLog;

    await allocation.update({
      notificationsSent: notifications,
    });
  }

  /**
   * Send reminder notification for overdue capital calls
   */
  async sendCapitalCallReminder(allocationId: number): Promise<void> {
    const allocation = await CapitalAllocation.findByPk(allocationId, {
      include: [
        { model: CapitalActivity, as: 'capitalActivity' },
        { model: InvestorEntity, as: 'investorEntity' },
        { model: Fund, as: 'fund' },
      ],
    });

    if (!allocation) {
      throw new Error('Capital allocation not found');
    }

    if (allocation.status === 'paid') {
      throw new Error('Cannot send reminder for paid allocation');
    }

    // Check if due date has passed
    if (!allocation.dueDate || allocation.dueDate > new Date()) {
      throw new Error('Capital call is not overdue');
    }

    const template = await NotificationTemplate.findOne({
      where: {
        type: 'reminder',
        isActive: true,
      },
    });

    if (!template) {
      throw new Error('No active reminder template found');
    }

    // Generate and send reminder notification
    // Implementation similar to capital call notification
    // but with reminder-specific template and urgency
  }

  /**
   * Prepare template variables from models
   */
  private prepareTemplateVariables(
    fund: Fund,
    investorEntity: InvestorEntity,
    capitalActivity: CapitalActivity,
    commitment: any,
    allocationData: Record<string, any>
  ): TemplateVariables {
    return {
      fund: {
        name: fund.name,
        code: fund.code,
        currency: fund.currency,
      },
      investor: {
        name: investorEntity.name,
        legalName: investorEntity.legalName,
        primaryContact: investorEntity.primaryContact,
        primaryEmail: investorEntity.primaryEmail,
      },
      capitalActivity: {
        eventType: capitalActivity.eventType,
        eventNumber: capitalActivity.eventNumber,
        eventDate: capitalActivity.eventDate.toISOString().split('T')[0],
        dueDate: capitalActivity.dueDate?.toISOString().split('T')[0],
        description: capitalActivity.description,
        totalAmount: capitalActivity.totalAmount,
      },
      allocation: {
        amount: allocationData.amount?.toString() || '0',
        percentageOfCommitment: allocationData.percentageOfCommitment?.toString() || '0',
        percentageOfTotal: allocationData.percentageOfTotal?.toString() || '0',
        dueDate: allocationData.dueDate,
      },
      commitment: {
        commitmentAmount: commitment.commitmentAmount,
        capitalCalled: commitment.capitalCalled,
        capitalReturned: commitment.capitalReturned,
        unfundedCommitment: commitment.unfundedCommitment,
      },
    };
  }

  /**
   * Generate notification content from template
   */
  private async generateNotificationContent(
    template: NotificationTemplate,
    variables: TemplateVariables,
    investorEntity: InvestorEntity
  ): Promise<NotificationData> {
    // Simple template variable replacement (can be enhanced with proper templating engine)
    let subject = template.subject;
    let body = template.bodyTemplate;

    // Replace variables in subject and body
    const flatVariables = this.flattenVariables(variables);
    
    for (const [key, value] of Object.entries(flatVariables)) {
      const placeholder = `{{${key}}}`;
      subject = subject.replace(new RegExp(placeholder, 'g'), String(value || ''));
      body = body.replace(new RegExp(placeholder, 'g'), String(value || ''));
    }

    // Determine recipients
    const recipients: NotificationRecipient[] = [];
    
    if (investorEntity.primaryEmail) {
      recipients.push({
        email: investorEntity.primaryEmail,
        name: investorEntity.primaryContact || investorEntity.name,
        type: 'primary',
      });
    }

    // Add default recipients from template
    if (template.defaultRecipients) {
      const defaultRecipients = template.defaultRecipients as any;
      if (defaultRecipients.cc) {
        defaultRecipients.cc.forEach((email: string) => {
          recipients.push({ email, name: email, type: 'cc' });
        });
      }
      if (defaultRecipients.bcc) {
        defaultRecipients.bcc.forEach((email: string) => {
          recipients.push({ email, name: email, type: 'bcc' });
        });
      }
    }

    return {
      subject,
      body,
      recipients,
      metadata: {
        templateId: template.id,
        templateVersion: template.version,
        investorEntityId: investorEntity.id,
        generatedAt: new Date().toISOString(),
      },
    };
  }

  /**
   * Flatten nested variables for template replacement
   */
  private flattenVariables(
    variables: TemplateVariables,
    prefix = ''
  ): Record<string, string> {
    const flattened: Record<string, string> = {};

    for (const [key, value] of Object.entries(variables)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;

      if (typeof value === 'object' && value !== null) {
        Object.assign(flattened, this.flattenVariables(value, fullKey));
      } else {
        flattened[fullKey] = String(value || '');
      }
    }

    return flattened;
  }

  /**
   * Send simple notification (internal use)
   */
  async sendSimpleNotification(notification: {
    type: string;
    title: string;
    message: string;
    recipients: string[];
    metadata?: Record<string, any>;
  }): Promise<void> {
    // Convert simple notification to full notification data
    const recipients: NotificationRecipient[] = notification.recipients.map(recipient => ({
      email: recipient,
      name: recipient,
      type: 'primary' as const
    }));

    const notificationData: NotificationData = {
      subject: notification.title,
      body: notification.message,
      recipients,
      metadata: notification.metadata || {}
    };

    await this.sendNotification(notificationData);
  }

  /**
   * Send notification (placeholder for actual email service integration)
   */
  async sendNotification(notificationData: NotificationData): Promise<void>;
  async sendNotification(notification: {
    type: string;
    title: string;
    message: string;
    recipients: string[];
    metadata?: Record<string, any>;
  }): Promise<void>;
  async sendNotification(notificationDataOrSimple: NotificationData | {
    type: string;
    title: string;
    message: string;
    recipients: string[];
    metadata?: Record<string, any>;
  }): Promise<void> {
    if ('subject' in notificationDataOrSimple) {
      const notificationData = notificationDataOrSimple as NotificationData;
      const { transporter } = this.createMailTransporter();
      const primary = notificationData.recipients.filter((r) => r.type === 'primary').map((r) => r.email);
      if (primary.length > 0) {
        await transporter.sendMail({
          from: process.env.SMTP_FROM || 'notices@stratcap.local',
          to: primary.join(','),
          cc: notificationData.recipients.filter((r) => r.type === 'cc').map((r) => r.email).join(',') || undefined,
          bcc: notificationData.recipients.filter((r) => r.type === 'bcc').map((r) => r.email).join(',') || undefined,
          subject: notificationData.subject,
          text: notificationData.body,
          attachments: notificationData.attachments?.map((a) => ({
            filename: a.filename,
            content: a.content,
            contentType: a.contentType,
          })),
        });
      }
    } else {
      const notification = notificationDataOrSimple;
      console.log('Sending simple notification:', {
        type: notification.type,
        title: notification.title,
        message: notification.message,
        recipients: notification.recipients,
        metadata: notification.metadata,
      });
    }
  }

  private createMailTransporter() {
    if (process.env.SMTP_HOST && process.env.SMTP_HOST.trim() && process.env.NODE_ENV !== 'test') {
      return {
        transportMode: 'smtp' as const,
        transporter: nodemailer.createTransport({
          host: process.env.SMTP_HOST.trim(),
          port: Number(process.env.SMTP_PORT || 587),
          secure: process.env.SMTP_SECURE === 'true',
          ...(process.env.SMTP_USER
            ? {
                auth: {
                  user: process.env.SMTP_USER,
                  pass: process.env.SMTP_PASS || '',
                },
              }
            : {}),
        }),
      };
    }

    return {
      transportMode: 'json' as const,
      transporter: nodemailer.createTransport({ jsonTransport: true }),
    };
  }

  /** Render an official Capital Call / Distribution Notice PDF buffer via pdfkit. */
  async renderCapitalCallNoticePdf(data: {
    fundName: string;
    fundCode: string;
    currency: string;
    eventType: string;
    eventNumber: string;
    eventDate: string;
    dueDate?: string;
    description: string;
    totalAmount: string;
    investorName: string;
    allocationAmount: string;
    unfundedCommitment?: string;
  }): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const title =
        data.eventType === 'distribution' ? 'Distribution Notice' : 'Capital Call Notice';
      const doc = new PDFDocument({
        size: 'LETTER',
        margin: 50,
        info: {
          Title: `${title} ${data.eventNumber} - ${data.investorName}`,
          Author: 'StratCap',
        },
      });
      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.font('Helvetica-Bold').fontSize(18).text(data.fundName, { align: 'left' });
      doc.font('Helvetica').fontSize(12).text(`${title} #${data.eventNumber} (${data.fundCode})`);
      doc.moveDown(0.5);
      doc.moveTo(50, doc.y).lineTo(560, doc.y).stroke();
      doc.moveDown(0.8);

      const line = (label: string, value: string) => {
        doc.font('Helvetica-Bold').fontSize(10).text(`${label}: `, { continued: true });
        doc.font('Helvetica').text(value);
      };

      line('Investor', data.investorName);
      line('Event Date', data.eventDate);
      if (data.dueDate) line('Due Date', data.dueDate);
      line('Currency', data.currency);
      line('Total Event Amount', `${data.currency} ${data.totalAmount}`);
      line('Investor Allocation', `${data.currency} ${data.allocationAmount}`);
      if (data.unfundedCommitment !== undefined) {
        line('Remaining Unfunded Commitment', `${data.currency} ${data.unfundedCommitment}`);
      }
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').text('Purpose / Description');
      doc.font('Helvetica').text(data.description || title);
      doc.moveDown(1.5);
      doc.fontSize(9).text('Issued via StratCap Institutional Platform.', { align: 'left' });

      doc.end();
    });
  }

  /** Persist a NotificationQueue entry and dispatch email (with optional PDF attachments). */
  async dispatchEmailWithQueue(params: {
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
  }) {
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
      }
    );

    const { transporter, transportMode } = this.createMailTransporter();
    try {
      const info: any = await transporter.sendMail({
        from: process.env.SMTP_FROM || 'notices@stratcap.local',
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

  /** Generate PDF notices for every investor allocation on a capital activity and email them. */
  async dispatchCapitalActivityNotices(activityId: number, createdBy: number) {
    const activity = await CapitalActivity.findByPk(activityId, {
      include: [
        { model: Fund, as: 'fund' },
        {
          model: CapitalAllocation,
          as: 'capitalAllocations',
          include: [
            { model: InvestorEntity, as: 'investorEntity' },
            { model: Commitment, as: 'commitment' },
          ],
        },
        {
          model: DistributionAllocation,
          as: 'distributionAllocations',
          include: [
            { model: InvestorEntity, as: 'investorEntity' },
            { model: Commitment, as: 'commitment' },
          ],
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

    let dispatched = 0;
    let skipped = 0;
    let failed = 0;
    const records: any[] = [];

    for (const allocation of allocations) {
      const investor: InvestorEntity | undefined = allocation.investorEntity;
      const commitment: Commitment | undefined = allocation.commitment;
      if (!investor || !investor.primaryEmail) {
        skipped += 1;
        records.push({
          allocationId: allocation.id,
          investorId: allocation.investorEntityId,
          investorName: investor?.name || 'Unknown Investor',
          status: 'skipped',
          reason: 'Missing investor primaryEmail',
        });
        continue;
      }

      const amount = String(
        isDistribution ? allocation.netDistribution || allocation.totalDistribution : allocation.allocationAmount
      );
      const eventDate = new Date(activity.eventDate).toISOString().split('T')[0];
      const dueDate = activity.dueDate ? new Date(activity.dueDate).toISOString().split('T')[0] : undefined;
      const currency = fund?.currency || activity.currency || 'USD';

      const pdf = await this.renderCapitalCallNoticePdf({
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
      });

      const noticeTitle = isDistribution ? 'Distribution Notice' : 'Capital Call Notice';
      const subject = `${fund?.code || 'Fund'} - ${noticeTitle} ${activity.eventNumber}`;
      const filename = `${(fund?.code || 'fund').toLowerCase()}-${activity.eventNumber}-inv-${investor.id}.pdf`;

      const dispatchRes = await this.dispatchEmailWithQueue({
        recipientId: investor.id,
        recipientType: 'investor',
        toEmail: investor.primaryEmail,
        subject,
        textBody: `Dear ${investor.name},\n\nAttached please find your ${noticeTitle} (${activity.eventNumber}) for ${fund?.name || 'the fund'} in the amount of ${currency} ${amount}.\n\nStratCap Operations`,
        attachments: [{ filename, content: pdf, contentType: 'application/pdf' }],
        createdBy,
        entityType: 'capital_activity',
        entityId: activity.id,
        metadata: {
          activityId: activity.id,
          allocationId: allocation.id,
          eventNumber: activity.eventNumber,
          eventType: activity.eventType,
        },
      });

      if (dispatchRes.status === 'sent') {
        dispatched += 1;
        const sentLog = { ...(allocation.notificationsSent || {}) };
        sentLog[`dispatch_${Date.now()}`] = {
          sentAt: new Date().toISOString(),
          recipient: investor.primaryEmail,
          queueId: dispatchRes.queueId,
          transportMode: dispatchRes.transportMode,
          filename,
        };
        await allocation.update({ notificationsSent: sentLog });
      } else {
        failed += 1;
      }

      records.push({
        allocationId: allocation.id,
        investorId: investor.id,
        investorName: investor.name,
        email: investor.primaryEmail,
        ...dispatchRes,
      });
    }

    return { activityId: activity.id, dispatched, skipped, failed, records };
  }

  /** Render Schedule K-1 PDFs for active investors in a fund and email them. */
  async dispatchFundK1Packages(fundId: number, taxYear: number, createdBy: number) {
    const fund = await Fund.findByPk(fundId);
    if (!fund) {
      throw new AppError('Fund not found', 404);
    }

    const commitments = await Commitment.findAll({
      where: { fundId, status: ['active', 'pending'] },
      include: [{ model: InvestorEntity, as: 'investorEntity' }],
    });

    const seenInvestors = new Set<number>();
    let dispatched = 0;
    let skipped = 0;
    let failed = 0;
    const records: any[] = [];

    for (const c of commitments) {
      const investor = (c as any).investorEntity as InvestorEntity | undefined;
      if (!investor || seenInvestors.has(investor.id)) continue;
      seenInvestors.add(investor.id);

      if (!investor.primaryEmail) {
        skipped += 1;
        records.push({
          investorId: investor.id,
          investorName: investor.name,
          status: 'skipped',
          reason: 'Missing investor primaryEmail',
        });
        continue;
      }

      const k1 = await investorStatementService.generateScheduleK1Package(investor.id, fundId, taxYear);
      const pdf = await investorStatementService.renderScheduleK1Pdf(k1);
      const filename = `k1-${fund.code.toLowerCase()}-${taxYear}-inv-${investor.id}.pdf`;
      const subject = `${fund.code} - Schedule K-1 Package (Tax Year ${taxYear})`;

      const dispatchRes = await this.dispatchEmailWithQueue({
        recipientId: investor.id,
        recipientType: 'investor',
        toEmail: investor.primaryEmail,
        subject,
        textBody: `Dear ${investor.name},\n\nAttached is your Tax Year ${taxYear} Schedule K-1 (Form 1065) tax package for ${fund.name}.\n\nStratCap Tax & Reporting`,
        attachments: [{ filename, content: pdf, contentType: 'application/pdf' }],
        createdBy,
        entityType: 'schedule_k1',
        entityId: fund.id,
        metadata: { fundId: fund.id, fundCode: fund.code, investorId: investor.id, taxYear },
      });

      if (dispatchRes.status === 'sent') dispatched += 1;
      else failed += 1;

      records.push({
        investorId: investor.id,
        investorName: investor.name,
        email: investor.primaryEmail,
        ...dispatchRes,
      });
    }

    return { fundId: fund.id, fundCode: fund.code, taxYear, dispatched, skipped, failed, records };
  }

  /** Fetch audit history of dispatched notices and K-1 emails. */
  async getDispatchHistory(filters?: { entityType?: string; entityId?: number; limit?: number }) {
    const where: Record<string, any> = { type: 'email' };
    if (filters?.entityType) where.entityType = filters.entityType;
    if (filters?.entityId) where.entityId = filters.entityId;
    return NotificationQueue.findAll({
      where,
      order: [['createdAt', 'DESC'], ['id', 'DESC']],
      limit: Math.min(200, Math.max(1, Number(filters?.limit || 50))),
    });
  }

  /**
   * Get notification history for an allocation
   */
  async getNotificationHistory(
    allocationId: number,
    allocationType: 'capital' | 'distribution'
  ) {
    let allocation;
    if (allocationType === 'capital') {
      allocation = await CapitalAllocation.findByPk(allocationId);
    } else {
      allocation = await DistributionAllocation.findByPk(allocationId);
    }

    if (!allocation) {
      throw new Error('Allocation not found');
    }

    return allocation.notificationsSent || {};
  }

  /**
   * Create or update notification template
   */
  async createNotificationTemplate(
    templateData: {
      name: string;
      type: 'capital_call' | 'distribution' | 'notice' | 'reminder' | 'confirmation';
      subject: string;
      bodyTemplate: string;
      variables: Record<string, any>;
      defaultRecipients?: Record<string, any>;
      settings?: Record<string, any>;
    },
    createdBy: number
  ): Promise<NotificationTemplate> {
    return NotificationTemplate.create({
      ...templateData,
      createdBy,
      version: 1,
      isActive: true,
    });
  }

  /**
   * Update existing notification template (creates new version)
   */
  async updateNotificationTemplate(
    templateId: number,
    updates: Partial<{
      subject: string;
      bodyTemplate: string;
      variables: Record<string, any>;
      defaultRecipients: Record<string, any>;
      settings: Record<string, any>;
    }>,
    lastModifiedBy: number
  ): Promise<NotificationTemplate> {
    const currentTemplate = await NotificationTemplate.findByPk(templateId);
    if (!currentTemplate) {
      throw new Error('Template not found');
    }

    // Deactivate current version
    await currentTemplate.update({ isActive: false });

    // Create new version
    return NotificationTemplate.create({
      name: currentTemplate.name,
      type: currentTemplate.type,
      subject: updates.subject || currentTemplate.subject,
      bodyTemplate: updates.bodyTemplate || currentTemplate.bodyTemplate,
      variables: updates.variables || currentTemplate.variables,
      defaultRecipients: updates.defaultRecipients || currentTemplate.defaultRecipients,
      settings: updates.settings || currentTemplate.settings,
      createdBy: currentTemplate.createdBy,
      lastModifiedBy,
      version: currentTemplate.version + 1,
      isActive: true,
    });
  }

  /**
   * Send transfer approval notification
   */
  async sendTransferApprovalNotification(transferId: number): Promise<void> {
    // This would typically load the transfer details and send appropriate notifications
    // For now, we'll send a simple notification
    await this.sendSimpleNotification({
      type: 'transfer_approval',
      title: 'Transfer Approval Required',
      message: `Transfer ${transferId} requires approval`,
      recipients: ['transfer_team', 'compliance_team'],
      metadata: {
        transferId,
        type: 'approval_required',
      },
    });
  }

  /**
   * Send transfer completion notification
   */
  async sendTransferCompletionNotification(transferId: number): Promise<void> {
    // This would typically load the transfer details and send appropriate notifications
    // For now, we'll send a simple notification
    await this.sendSimpleNotification({
      type: 'transfer_completion',
      title: 'Transfer Completed',
      message: `Transfer ${transferId} has been completed`,
      recipients: ['transfer_team', 'compliance_team'],
      metadata: {
        transferId,
        type: 'completion',
      },
    });
  }

  /**
   * Send transfer submission notification
   */
  async sendTransferSubmissionNotification(transferId: number): Promise<void> {
    // This would typically load the transfer details and send appropriate notifications
    // For now, we'll send a simple notification
    await this.sendSimpleNotification({
      type: 'transfer_submission',
      title: 'Transfer Submitted',
      message: `Transfer ${transferId} has been submitted for review`,
      recipients: ['transfer_team', 'compliance_team'],
      metadata: {
        transferId,
        type: 'submission',
      },
    });
  }
}

export default NotificationService;
export const notificationService = new NotificationService();