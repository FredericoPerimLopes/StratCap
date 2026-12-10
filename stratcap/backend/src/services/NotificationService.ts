import CapitalAllocation from '../models/CapitalAllocation';
import DistributionAllocation from '../models/DistributionAllocation';
import MailMessage from '../models/MailMessage';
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

class NotificationService {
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
    // Handle both full NotificationData and simple notification objects
    if ('subject' in notificationDataOrSimple) {
      // Full NotificationData
      const notificationData = notificationDataOrSimple as NotificationData;
      // This would integrate with an actual email service like SendGrid, AWS SES, etc.
      console.log('Sending notification:', {
        to: notificationData.recipients.filter(r => r.type === 'primary').map(r => r.email),
        cc: notificationData.recipients.filter(r => r.type === 'cc').map(r => r.email),
        bcc: notificationData.recipients.filter(r => r.type === 'bcc').map(r => r.email),
        subject: notificationData.subject,
        bodyLength: notificationData.body.length,
        attachmentCount: notificationData.attachments?.length || 0,
      });
    } else {
      // Simple notification object
      const notification = notificationDataOrSimple;
      console.log('Sending simple notification:', {
        type: notification.type,
        title: notification.title,
        message: notification.message,
        recipients: notification.recipients,
        metadata: notification.metadata,
      });
    }

    // For now, just log that notification would be sent
    // In production, implement actual email sending logic
  }

  /**
   * The notices and reminders written for an allocation, newest first.
   */
  async getNotificationHistory(
    allocationId: number,
    allocationType: 'capital' | 'distribution'
  ) {
    const allocation = allocationType === 'capital'
      ? await CapitalAllocation.findByPk(allocationId)
      : await DistributionAllocation.findByPk(allocationId);
    if (!allocation) {
      throw new AppError('Allocation not found', 404);
    }

    return MailMessage.findAll({
      attributes: ['id', 'kind', 'status', 'toAddress', 'subject', 'sentAt', 'lastError', 'createdAt'],
      where: {
        capitalActivityId: allocation.capitalActivityId,
        allocationId,
        kind: allocationType === 'capital' ? ['capital_call', 'reminder'] : ['distribution'],
      },
      order: [['id', 'DESC']],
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