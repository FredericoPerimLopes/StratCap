import CapitalActivity from '../../models/CapitalActivity';
import NotificationTemplate from '../../models/NotificationTemplate';
import InvestorEntity from '../../models/InvestorEntity';
import Fund from '../../models/Fund';

/** {{placeholder}} rendering for admin-editable NotificationTemplates (moved from NotificationService). */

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

export function prepareTemplateVariables(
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

/** Flatten nested variables for template replacement */
export function flattenVariables(variables: TemplateVariables | Record<string, any>, prefix = ''): Record<string, string> {
  const flattened: Record<string, string> = {};
  for (const [key, value] of Object.entries(variables)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'object' && value !== null) {
      Object.assign(flattened, flattenVariables(value, fullKey));
    } else {
      flattened[fullKey] = String(value || '');
    }
  }
  return flattened;
}

/** Generate notification content from template */
export async function generateNotificationContent(
  template: NotificationTemplate,
  variables: TemplateVariables,
  investorEntity: InvestorEntity
): Promise<NotificationData> {
  // Simple template variable replacement (can be enhanced with proper templating engine)
  let subject = template.subject;
  let body = template.bodyTemplate;

  const flatVariables = flattenVariables(variables);
  for (const [key, value] of Object.entries(flatVariables)) {
    const placeholder = `{{${key}}}`;
    subject = subject.replace(new RegExp(placeholder, 'g'), String(value || ''));
    body = body.replace(new RegExp(placeholder, 'g'), String(value || ''));
  }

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
