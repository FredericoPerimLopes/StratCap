import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const PAYMENT_INSTRUCTION_STATUSES = [
  'pending',
  'included',
  'sent',
  'settled',
  'returned',
  'failed',
  'cancelled',
] as const;
export type PaymentInstructionStatus = typeof PAYMENT_INSTRUCTION_STATUSES[number];

/** Statuses after which the payable is free to be paid again (claim released). */
export const RELEASED_CLAIM_STATUSES: PaymentInstructionStatus[] = ['returned', 'failed', 'cancelled'];

export const PAYMENT_SOURCE_TYPES = ['capital_activity', 'waterfall_calculation', 'hedge_redemption', 'ad_hoc'] as const;
export type PaymentSourceType = typeof PAYMENT_SOURCE_TYPES[number];

export interface PaymentInstructionAttributes {
  id: number;
  batchId: number;
  fundId: number;
  investorEntityId: number;
  amount: string;
  currency: string;
  endToEndId: string;
  status: PaymentInstructionStatus;
  settledAt?: Date | null;
  bankReference?: string | null;
  bankAccountId: number;
  sourceType: PaymentSourceType;
  sourceId?: number | null;
  /** One live claim per payable: `<sourceType>:<sourceId>:<investorEntityId>`. */
  sourceKey: string;
  claimActive: boolean;
  sourceRefs?: Record<string, unknown> | null;
  creditorName: string;
  paymentRail: string;
  accountMasked?: string | null;
  remittanceInfo?: string | null;
  traceNumber?: string | null;
  /** Encrypted JSON of the bank details used in the file, taken at release. */
  snapshotEncrypted?: string | null;
  snapshotTakenAt?: Date | null;
  returnedAt?: Date | null;
  returnReason?: string | null;
  returnReasonCode?: string | null;
  statementLineId?: number | null;
  metadata?: Record<string, unknown> | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PaymentInstructionCreationAttributes = Optional<
  PaymentInstructionAttributes,
  | 'id'
  | 'status'
  | 'settledAt'
  | 'bankReference'
  | 'sourceId'
  | 'claimActive'
  | 'sourceRefs'
  | 'accountMasked'
  | 'remittanceInfo'
  | 'traceNumber'
  | 'snapshotEncrypted'
  | 'snapshotTakenAt'
  | 'returnedAt'
  | 'returnReason'
  | 'returnReasonCode'
  | 'statementLineId'
  | 'metadata'
  | 'createdAt'
  | 'updatedAt'
>;

class PaymentInstruction
  extends Model<PaymentInstructionAttributes, PaymentInstructionCreationAttributes>
  implements PaymentInstructionAttributes {
  public id!: number;
  public batchId!: number;
  public fundId!: number;
  public investorEntityId!: number;
  public amount!: string;
  public currency!: string;
  public endToEndId!: string;
  public status!: PaymentInstructionStatus;
  public settledAt?: Date | null;
  public bankReference?: string | null;
  public bankAccountId!: number;
  public sourceType!: PaymentSourceType;
  public sourceId?: number | null;
  public sourceKey!: string;
  public claimActive!: boolean;
  public sourceRefs?: Record<string, unknown> | null;
  public creditorName!: string;
  public paymentRail!: string;
  public accountMasked?: string | null;
  public remittanceInfo?: string | null;
  public traceNumber?: string | null;
  public snapshotEncrypted?: string | null;
  public snapshotTakenAt?: Date | null;
  public returnedAt?: Date | null;
  public returnReason?: string | null;
  public returnReasonCode?: string | null;
  public statementLineId?: number | null;
  public metadata?: Record<string, unknown> | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  /** The encrypted snapshot never leaves the server. */
  public toJSON(): Record<string, unknown> {
    const json = { ...(super.toJSON() as unknown as Record<string, unknown>) };
    delete json.snapshotEncrypted;
    return json;
  }

  public static associate(models: any) {
    PaymentInstruction.belongsTo(models.PaymentBatch, { foreignKey: 'batchId', as: 'batch' });
    PaymentInstruction.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
    PaymentInstruction.belongsTo(models.InvestorBankAccount, { foreignKey: 'bankAccountId', as: 'bankAccount' });
  }
}

PaymentInstruction.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    batchId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'PaymentBatches', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
      onDelete: 'NO ACTION',
      onUpdate: 'CASCADE',
    },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorEntities', key: 'id' },
      onDelete: 'NO ACTION',
      onUpdate: 'CASCADE',
    },
    amount: { type: DataTypes.DECIMAL(20, 2), allowNull: false },
    currency: { type: DataTypes.CHAR(3), allowNull: false },
    endToEndId: { type: DataTypes.STRING(35), allowNull: false, unique: true },
    status: {
      type: DataTypes.ENUM(...PAYMENT_INSTRUCTION_STATUSES),
      allowNull: false,
      defaultValue: 'pending',
    },
    settledAt: { type: DataTypes.DATE, allowNull: true },
    bankReference: { type: DataTypes.STRING(140), allowNull: true },
    bankAccountId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorBankAccounts', key: 'id' },
      onDelete: 'NO ACTION',
      onUpdate: 'CASCADE',
    },
    sourceType: { type: DataTypes.ENUM(...PAYMENT_SOURCE_TYPES), allowNull: false },
    sourceId: { type: DataTypes.INTEGER, allowNull: true },
    sourceKey: { type: DataTypes.STRING(120), allowNull: false },
    claimActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    sourceRefs: { type: DataTypes.JSONB, allowNull: true },
    creditorName: { type: DataTypes.STRING(140), allowNull: false },
    paymentRail: { type: DataTypes.STRING(10), allowNull: false },
    accountMasked: { type: DataTypes.STRING(40), allowNull: true },
    remittanceInfo: { type: DataTypes.STRING(140), allowNull: true },
    traceNumber: { type: DataTypes.STRING(15), allowNull: true },
    snapshotEncrypted: { type: DataTypes.TEXT, allowNull: true },
    snapshotTakenAt: { type: DataTypes.DATE, allowNull: true },
    returnedAt: { type: DataTypes.DATE, allowNull: true },
    returnReason: { type: DataTypes.STRING(500), allowNull: true },
    returnReasonCode: { type: DataTypes.STRING(10), allowNull: true },
    statementLineId: { type: DataTypes.INTEGER, allowNull: true },
    metadata: { type: DataTypes.JSONB, allowNull: true, defaultValue: {} },
  },
  {
    sequelize,
    modelName: 'PaymentInstruction',
    tableName: 'PaymentInstructions',
    underscored: true,
    indexes: [
      { name: 'payment_instructions_batch_idx', fields: ['batch_id'] },
      { name: 'payment_instructions_investor_idx', fields: ['investor_entity_id'] },
      { name: 'payment_instructions_status_idx', fields: ['status'] },
      // The same payable can be live in at most one batch; cancelled/returned/failed release it.
      { name: 'payment_instructions_live_source_uidx', unique: true, fields: ['source_key'], where: { claim_active: true } },
    ],
  },
);

export default PaymentInstruction;
