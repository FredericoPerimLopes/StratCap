import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const SUBSCRIPTION_STATUSES = [
  'invited',
  'draft',
  'submitted',
  'under_review',
  'changes_requested',
  'approved',
  'countersigned',
  'rejected',
  'withdrawn',
  'expired',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface StatusHistoryEntry {
  from: SubscriptionStatus | null;
  to: SubscriptionStatus;
  by: number | null;
  at: string;
  comment?: string | null;
}

export interface SectionComment {
  id: string;
  section: string;
  comment: string;
  authorId: number;
  authorRole: string;
  at: string;
  resolved: boolean;
}

export interface ApplicationDocumentRef {
  documentId: string;
  docType: string;
  filename: string;
  size: number;
  checksum: string;
  uploadedBy: number;
  uploadedAt: string;
}

/** The agreement PDF shown to signers: stored once, so every signer hashes the same bytes. */
export interface PreparedDocumentRef {
  storageDriver: 'local' | 's3';
  storageKey: string;
  sha256: string;
  size: number;
  dataHash: string;
  preparedAt: string;
  preparedBy: number;
}

interface SubscriptionApplicationAttributes {
  id: number;
  fundId: number;
  investorEntityId: number;
  investorClassId?: number | null;
  status: SubscriptionStatus;
  invitedUserId?: number | null;
  invitedEmail?: string | null;
  inviteTokenHash?: string | null;
  inviteExpiresAt?: Date | null;
  data: Record<string, any>;
  /** Encrypted with FieldEncryption; never serialized. */
  taxIdEncrypted?: string | null;
  taxIdLast4?: string | null;
  requestedAmount?: string | null;
  currency?: string | null;
  dataHash?: string | null;
  sectionComments: SectionComment[];
  kycChecklist: Record<string, any>;
  statusHistory: StatusHistoryEntry[];
  documents: ApplicationDocumentRef[];
  preparedDocument?: PreparedDocumentRef | null;
  executedDocumentId?: string | null;
  executedDocumentHash?: string | null;
  executedStorageDriver?: string | null;
  executedStorageKey?: string | null;
  commitmentId?: number | null;
  submittedAt?: Date | null;
  approvedAt?: Date | null;
  approvedBy?: number | null;
  countersignedAt?: Date | null;
  rejectionReason?: string | null;
  expiresAt?: Date | null;
  createdBy: number;
  updatedBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  SubscriptionApplicationAttributes,
  'id' | 'status' | 'data' | 'sectionComments' | 'kycChecklist' | 'statusHistory' | 'documents' | 'createdAt' | 'updatedAt'
>;

class SubscriptionApplication
  extends Model<SubscriptionApplicationAttributes, CreationAttributes>
  implements SubscriptionApplicationAttributes {
  public id!: number;
  public fundId!: number;
  public investorEntityId!: number;
  public investorClassId?: number | null;
  public status!: SubscriptionStatus;
  public invitedUserId?: number | null;
  public invitedEmail?: string | null;
  public inviteTokenHash?: string | null;
  public inviteExpiresAt?: Date | null;
  public data!: Record<string, any>;
  public taxIdEncrypted?: string | null;
  public taxIdLast4?: string | null;
  public requestedAmount?: string | null;
  public currency?: string | null;
  public dataHash?: string | null;
  public sectionComments!: SectionComment[];
  public kycChecklist!: Record<string, any>;
  public statusHistory!: StatusHistoryEntry[];
  public documents!: ApplicationDocumentRef[];
  public preparedDocument?: PreparedDocumentRef | null;
  public executedDocumentId?: string | null;
  public executedDocumentHash?: string | null;
  public executedStorageDriver?: string | null;
  public executedStorageKey?: string | null;
  public commitmentId?: number | null;
  public submittedAt?: Date | null;
  public approvedAt?: Date | null;
  public approvedBy?: number | null;
  public countersignedAt?: Date | null;
  public rejectionReason?: string | null;
  public expiresAt?: Date | null;
  public createdBy!: number;
  public updatedBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  static associate(models: any) {
    SubscriptionApplication.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    SubscriptionApplication.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
    SubscriptionApplication.belongsTo(models.InvestorClass, { foreignKey: 'investorClassId', as: 'investorClass' });
    SubscriptionApplication.belongsTo(models.Commitment, { foreignKey: 'commitmentId', as: 'commitment' });
    SubscriptionApplication.hasMany(models.SubscriptionSignature, { foreignKey: 'applicationId', as: 'signatures' });
  }
}

SubscriptionApplication.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' } },
    investorEntityId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'InvestorEntities', key: 'id' } },
    investorClassId: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'InvestorClasses', key: 'id' } },
    status: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'invited',
      validate: { isIn: [SUBSCRIPTION_STATUSES as unknown as string[]] },
    },
    invitedUserId: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
    invitedEmail: { type: DataTypes.STRING(255), allowNull: true },
    inviteTokenHash: { type: DataTypes.STRING(64), allowNull: true, unique: true },
    inviteExpiresAt: { type: DataTypes.DATE, allowNull: true },
    data: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    taxIdEncrypted: { type: DataTypes.TEXT, allowNull: true },
    taxIdLast4: { type: DataTypes.STRING(4), allowNull: true },
    requestedAmount: { type: DataTypes.DECIMAL(20, 2), allowNull: true },
    currency: { type: DataTypes.STRING(3), allowNull: true },
    dataHash: { type: DataTypes.STRING(64), allowNull: true },
    sectionComments: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    kycChecklist: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    statusHistory: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    documents: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    preparedDocument: { type: DataTypes.JSONB, allowNull: true },
    executedDocumentId: { type: DataTypes.UUID, allowNull: true },
    executedDocumentHash: { type: DataTypes.STRING(64), allowNull: true },
    executedStorageDriver: { type: DataTypes.STRING(16), allowNull: true },
    executedStorageKey: { type: DataTypes.STRING(512), allowNull: true },
    commitmentId: { type: DataTypes.INTEGER, allowNull: true, unique: true, references: { model: 'Commitments', key: 'id' } },
    submittedAt: { type: DataTypes.DATE, allowNull: true },
    approvedAt: { type: DataTypes.DATE, allowNull: true },
    approvedBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
    countersignedAt: { type: DataTypes.DATE, allowNull: true },
    rejectionReason: { type: DataTypes.TEXT, allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: true },
    createdBy: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Users', key: 'id' } },
    updatedBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
  },
  {
    sequelize,
    modelName: 'SubscriptionApplication',
    tableName: 'SubscriptionApplications',
    indexes: [
      { name: 'subscription_applications_investor_entity_id', fields: ['investor_entity_id'] },
      { name: 'subscription_applications_fund_id', fields: ['fund_id'] },
      { name: 'subscription_applications_status', fields: ['status'] },
    ],
  },
);

export default SubscriptionApplication;
export { SubscriptionApplication };
