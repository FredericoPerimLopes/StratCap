import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * Every email the app has tried to send, whichever transport it went through.
 * - queued: saved, waiting for the mailer to pick it up.
 * - sending: the mailer has claimed it and is talking to the mail server.
 * - sent: the SMTP server accepted it.
 * - outboxed: no SMTP server is configured, so it is held here and was not emailed.
 * - failed: the SMTP server refused it or could not be reached; `lastError` says why.
 * - no_address: the recipient has no email address on file, so there was nothing to send to.
 */
export const MAIL_STATUSES = ['queued', 'sending', 'sent', 'outboxed', 'failed', 'no_address'] as const;
export type MailStatus = (typeof MAIL_STATUSES)[number];
export const MAIL_KINDS = ['capital_call', 'distribution', 'reminder', 'password_reset'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

interface MailMessageAttributes {
  id: number;
  kind: MailKind;
  status: MailStatus;
  toAddress?: string | null;
  toName?: string | null;
  subject: string;
  html: string;
  text: string;
  transport?: 'smtp' | 'outbox' | null;
  attempts: number;
  lastError?: string | null;
  nextAttemptAt?: Date | null;
  sentAt?: Date | null;
  providerMessageId?: string | null;
  /** Carries a sign-in secret: admins only, and the body is removed once it has been sent. */
  sensitive: boolean;
  fundId?: number | null;
  capitalActivityId?: number | null;
  /** A CapitalAllocation id for call notices and reminders, a DistributionAllocation id for distribution notices. */
  allocationId?: number | null;
  investorEntityId?: number | null;
  userId?: number | null;
  templateId?: number | null;
  resendOfId?: number | null;
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type MailMessageCreation = Optional<
  MailMessageAttributes,
  'id' | 'status' | 'attempts' | 'sensitive' | 'createdAt' | 'updatedAt'
>;

class MailMessage extends Model<MailMessageAttributes, MailMessageCreation> implements MailMessageAttributes {
  public declare id: number;
  public declare kind: MailKind;
  public declare status: MailStatus;
  public declare toAddress?: string | null;
  public declare toName?: string | null;
  public declare subject: string;
  public declare html: string;
  public declare text: string;
  public declare transport?: 'smtp' | 'outbox' | null;
  public declare attempts: number;
  public declare lastError?: string | null;
  public declare nextAttemptAt?: Date | null;
  public declare sentAt?: Date | null;
  public declare providerMessageId?: string | null;
  public declare sensitive: boolean;
  public declare fundId?: number | null;
  public declare capitalActivityId?: number | null;
  public declare allocationId?: number | null;
  public declare investorEntityId?: number | null;
  public declare userId?: number | null;
  public declare templateId?: number | null;
  public declare resendOfId?: number | null;
  public declare createdBy?: number | null;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  public declare readonly attachments?: any[];

  static associate(models: any) {
    MailMessage.hasMany(models.MailAttachment, { foreignKey: 'mailMessageId', as: 'attachments', onDelete: 'CASCADE' });
    models.MailAttachment.belongsTo(MailMessage, { foreignKey: 'mailMessageId', as: 'message', onDelete: 'CASCADE' });
    MailMessage.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund', onDelete: 'SET NULL' });
    MailMessage.belongsTo(models.CapitalActivity, { foreignKey: 'capitalActivityId', as: 'capitalActivity', onDelete: 'SET NULL' });
    MailMessage.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity', onDelete: 'SET NULL' });
  }
}

// History outlives what it points at: deleting a fund, activity, investor or user blanks the link and keeps the message.
const link = (table: string) => ({
  type: DataTypes.INTEGER,
  allowNull: true,
  references: { model: table, key: 'id' },
  onDelete: 'SET NULL',
});

MailMessage.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    kind: { type: DataTypes.STRING(30), allowNull: false, validate: { isIn: [[...MAIL_KINDS]] } },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'queued', validate: { isIn: [[...MAIL_STATUSES]] } },
    toAddress: { type: DataTypes.STRING, allowNull: true },
    toName: { type: DataTypes.STRING, allowNull: true },
    subject: { type: DataTypes.STRING(500), allowNull: false },
    html: { type: DataTypes.TEXT, allowNull: false },
    text: { type: DataTypes.TEXT, allowNull: false },
    transport: { type: DataTypes.STRING(10), allowNull: true },
    attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lastError: { type: DataTypes.TEXT, allowNull: true },
    nextAttemptAt: { type: DataTypes.DATE, allowNull: true },
    sentAt: { type: DataTypes.DATE, allowNull: true },
    providerMessageId: { type: DataTypes.STRING, allowNull: true },
    sensitive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    fundId: link('Funds'),
    capitalActivityId: link('CapitalActivities'),
    allocationId: { type: DataTypes.INTEGER, allowNull: true },
    investorEntityId: link('InvestorEntities'),
    userId: link('Users'),
    templateId: { type: DataTypes.INTEGER, allowNull: true },
    resendOfId: { type: DataTypes.INTEGER, allowNull: true },
    createdBy: link('Users'),
  },
  {
    sequelize,
    modelName: 'MailMessage',
    tableName: 'MailMessages',
    timestamps: true,
    indexes: [
      { fields: ['status', 'next_attempt_at'] },
      { fields: ['capital_activity_id', 'allocation_id'] },
      { fields: ['created_at'] },
    ],
  }
);

export default MailMessage;
