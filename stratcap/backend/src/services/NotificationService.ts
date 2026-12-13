import CapitalActivity from '../models/CapitalActivity';
import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import NotificationTemplate from '../models/NotificationTemplate';
import InvestorEntity from '../models/InvestorEntity';
import Fund from '../models/Fund';
import Commitment from '../models/Commitment';
import { createMailTransporter } from './notifications/mailer';
import { DirectEmailParams, sendEmailNowWithLog } from './notifications/directSend';
import { NoticePdfData, renderCapitalCallNoticePdf } from './notifications/noticePdf';
import {
  DispatchOptions,
  dispatchCapitalActivityNotices,
  dispatchFundK1Packages,
  getDispatchHistory,
} from './notifications/dispatch';
import {
  generateNotificationContent,
  NotificationData,
  NotificationRecipient,
  prepareTemplateVariables,
} from './notifications/templateEngine';

export type { NotificationData, NotificationRecipient, TemplateVariables } from './notifications/templateEngine';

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
      Commitment.findByPk(allocation.commitmentId),
    ]);

    if (!fund || !investorEntity || !commitment) {
      throw new Error('Required data not found for notification');
    }

    // Prepare template variables
    const variables = prepareTemplateVariables(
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
    const notificationData = await generateNotificationContent(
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
      Commitment.findByPk(allocation.commitmentId),
    ]);

    if (!fund || !investorEntity || !commitment) {
      throw new Error('Required data not found for notification');
    }

    // Prepare template variables with distribution-specific data
    const variables = prepareTemplateVariables(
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
    const notificationData = await generateNotificationContent(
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
    return createMailTransporter();
  }

  /** Render an official Capital Call / Distribution Notice PDF buffer via pdfkit. */
  async renderCapitalCallNoticePdf(data: NoticePdfData): Promise<Buffer> {
    return renderCapitalCallNoticePdf(data);
  }

  /**
   * Send one email now (not through the outbox worker) and log it in NotificationQueue. Bulk LP
   * mailings use the queued dispatch methods below instead.
   */
  async dispatchEmailWithQueue(params: DirectEmailParams) {
    return sendEmailNowWithLog(params);
  }

  /**
   * Queue PDF notices for every investor allocation on a capital activity. Delivery happens in the
   * notification worker (src/services/notifications/worker.ts), not in this call.
   */
  async dispatchCapitalActivityNotices(activityId: number, createdBy: number, options: DispatchOptions = {}) {
    return dispatchCapitalActivityNotices(activityId, createdBy, options);
  }

  /** Queue Schedule K-1 PDFs for the active investors in a fund (sent by the notification worker). */
  async dispatchFundK1Packages(fundId: number, taxYear: number, createdBy: number, options: DispatchOptions = {}) {
    return dispatchFundK1Packages(fundId, taxYear, createdBy, options);
  }

  /** Fetch audit history of dispatched notices and K-1 emails. */
  async getDispatchHistory(filters?: { entityType?: string; entityId?: number; limit?: number }) {
    return getDispatchHistory(filters);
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