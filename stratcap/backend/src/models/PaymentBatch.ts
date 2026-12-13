import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';
import { PAYMENT_SOURCE_TYPES, PaymentSourceType } from './PaymentInstruction';

export const PAYMENT_BATCH_STATUSES = [
  'draft',
  'pending_approval',
  'released',
  'sent',
  'partially_settled',
  'settled',
  /** Every payment finished, at least one returned or failed: not shown as settled. */
  'closed_with_returns',
  'cancelled',
] as const;
export type PaymentBatchStatus = typeof PAYMENT_BATCH_STATUSES[number];

export const PAYMENT_FILE_FORMATS = ['nacha', 'pain001'] as const;
export type PaymentFileFormat = typeof PAYMENT_FILE_FORMATS[number];

export interface PaymentException {
  investorEntityId: number;
  investorName?: string | null;
  amount: string;
  currency: string;
  reason: string;
  detail: string;
  sourceKey: string;
  bankAccountId?: number | null;
  coolingOffUntil?: string | null;
  existingBatchId?: number | null;
}

export interface PaymentBatchAttributes {
  id: number;
  fundId: number;
  reference: string;
  sourceType: PaymentSourceType;
  sourceId?: number | null;
  format: PaymentFileFormat;
  currency: string;
  status: PaymentBatchStatus;
  totalAmount: string;
  instructionCount: number;
  exceptions: PaymentException[];
  requestedExecutionDate: string;
  description?: string | null;
  approvalRequestId?: number | null;
  lastApprovalError?: string | null;
  createdBy: number;
  submittedBy?: number | null;
  submittedAt?: Date | null;
  releasedAt?: Date | null;
  releasedBy?: number | null;
  fileStorageDriver?: string | null;
  fileStorageKey?: string | null;
  fileName?: string | null;
  fileSha256?: string | null;
  fileSize?: number | null;
  fileContentType?: string | null;
  sentAt?: Date | null;
  sentBy?: number | null;
  cancelledAt?: Date | null;
  cancelledBy?: number | null;
  cancelReason?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PaymentBatchCreationAttributes = Optional<
  PaymentBatchAttributes,
  | 'id'
  | 'sourceId'
  | 'status'
  | 'totalAmount'
  | 'instructionCount'
  | 'exceptions'
  | 'description'
  | 'approvalRequestId'
  | 'lastApprovalError'
  | 'submittedBy'
  | 'submittedAt'
  | 'releasedAt'
  | 'releasedBy'
  | 'fileStorageDriver'
  | 'fileStorageKey'
  | 'fileName'
  | 'fileSha256'
  | 'fileSize'
  | 'fileContentType'
  | 'sentAt'
  | 'sentBy'
  | 'cancelledAt'
  | 'cancelledBy'
  | 'cancelReason'
  | 'metadata'
  | 'createdAt'
  | 'updatedAt'
>;

class PaymentBatch extends Model<PaymentBatchAttributes, PaymentBatchCreationAttributes> implements PaymentBatchAttributes {
  public id!: number;
  public fundId!: number;
  public reference!: string;
  public sourceType!: PaymentSourceType;
  public sourceId?: number | null;
  public format!: PaymentFileFormat;
  public currency!: string;
  public status!: PaymentBatchStatus;
  public totalAmount!: string;
  public instructionCount!: number;
  public exceptions!: PaymentException[];
  public requestedExecutionDate!: string;
  public description?: string | null;
  public approvalRequestId?: number | null;
  public lastApprovalError?: string | null;
  public createdBy!: number;
  public submittedBy?: number | null;
  public submittedAt?: Date | null;
  public releasedAt?: Date | null;
  public releasedBy?: number | null;
  public fileStorageDriver?: string | null;
  public fileStorageKey?: string | null;
  public fileName?: string | null;
  public fileSha256?: string | null;
  public fileSize?: number | null;
  public fileContentType?: string | null;
  public sentAt?: Date | null;
  public sentBy?: number | null;
  public cancelledAt?: Date | null;
  public cancelledBy?: number | null;
  public cancelReason?: string | null;
  public metadata?: Record<string, unknown> | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  /** Storage keys are internal; downloads go through a signed URL. */
  public toJSON(): Record<string, unknown> {
    const json = { ...(super.toJSON() as unknown as Record<string, unknown>) };
    delete json.fileStorageKey;
    delete json.fileStorageDriver;
    return json;
  }

  public static associate(models: any) {
    PaymentBatch.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    PaymentBatch.hasMany(models.PaymentInstruction, { foreignKey: 'batchId', as: 'instructions' });
  }
}

// A fresh object per attribute: Sequelize writes the column name into the definition it is given.
const userRef = () => ({
  type: DataTypes.INTEGER,
  allowNull: true,
  references: { model: 'Users', key: 'id' },
  onDelete: 'SET NULL',
  onUpdate: 'CASCADE',
});

PaymentBatch.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
      onDelete: 'NO ACTION',
      onUpdate: 'CASCADE',
    },
    reference: { type: DataTypes.STRING(35), allowNull: false, unique: true },
    sourceType: { type: DataTypes.ENUM(...PAYMENT_SOURCE_TYPES), allowNull: false },
    sourceId: { type: DataTypes.INTEGER, allowNull: true },
    format: { type: DataTypes.ENUM(...PAYMENT_FILE_FORMATS), allowNull: false },
    currency: { type: DataTypes.CHAR(3), allowNull: false },
    status: { type: DataTypes.ENUM(...PAYMENT_BATCH_STATUSES), allowNull: false, defaultValue: 'draft' },
    totalAmount: { type: DataTypes.DECIMAL(20, 2), allowNull: false, defaultValue: '0.00' },
    instructionCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    exceptions: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    requestedExecutionDate: { type: DataTypes.DATEONLY, allowNull: false },
    description: { type: DataTypes.STRING(140), allowNull: true },
    approvalRequestId: { type: DataTypes.INTEGER, allowNull: true },
    lastApprovalError: { type: DataTypes.TEXT, allowNull: true },
    createdBy: { ...userRef(), allowNull: false, onDelete: 'NO ACTION' },
    submittedBy: userRef(),
    submittedAt: { type: DataTypes.DATE, allowNull: true },
    releasedAt: { type: DataTypes.DATE, allowNull: true },
    releasedBy: userRef(),
    fileStorageDriver: { type: DataTypes.STRING(10), allowNull: true },
    fileStorageKey: { type: DataTypes.STRING(512), allowNull: true },
    fileName: { type: DataTypes.STRING(255), allowNull: true },
    fileSha256: { type: DataTypes.STRING(64), allowNull: true },
    fileSize: { type: DataTypes.INTEGER, allowNull: true },
    fileContentType: { type: DataTypes.STRING(100), allowNull: true },
    sentAt: { type: DataTypes.DATE, allowNull: true },
    sentBy: userRef(),
    cancelledAt: { type: DataTypes.DATE, allowNull: true },
    cancelledBy: userRef(),
    cancelReason: { type: DataTypes.STRING(500), allowNull: true },
    metadata: { type: DataTypes.JSONB, allowNull: true, defaultValue: {} },
  },
  {
    sequelize,
    modelName: 'PaymentBatch',
    tableName: 'PaymentBatches',
    underscored: true,
    indexes: [
      { name: 'payment_batches_fund_status_idx', fields: ['fund_id', 'status'] },
      { name: 'payment_batches_source_idx', fields: ['source_type', 'source_id'] },
    ],
  },
);

export default PaymentBatch;
