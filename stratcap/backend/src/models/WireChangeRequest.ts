import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const WIRE_CHANGE_STATUSES = [
  'pending_callback',
  'pending_approval',
  'approval_failed',
  'activated',
  'rejected',
  'cancelled',
] as const;
export type WireChangeStatus = typeof WIRE_CHANGE_STATUSES[number];

export const OPEN_WIRE_CHANGE_STATUSES: WireChangeStatus[] = ['pending_callback', 'pending_approval', 'approval_failed'];

export const CALLBACK_OUTCOMES = ['confirmed', 'denied', 'no_answer'] as const;
export type CallbackOutcome = typeof CALLBACK_OUTCOMES[number];

/** A contact on file when the request was made. Phones are only ever chosen from this list. */
export interface ContactOnFile {
  id: string;
  kind: 'email' | 'phone';
  label: string;
  value: string;
  source: string;
}

export interface CallbackAttempt {
  recordedBy: number;
  recordedAt: string;
  calledAt: string;
  contactId: string;
  contactName: string;
  phoneMasked: string;
  outcome: CallbackOutcome;
  notes?: string | null;
}

export interface WireChangeRequestAttributes {
  id: number;
  investorEntityId: number;
  currency: string;
  newBankAccountId: number;
  previousBankAccountId?: number | null;
  requestedBy: number;
  requestSource: 'lp' | 'gp';
  reason: string;
  status: WireChangeStatus;
  contactsOnFile: ContactOnFile[];
  callbackAttempts: CallbackAttempt[];
  callbackVerifiedBy?: number | null;
  callbackVerifiedAt?: Date | null;
  approvalRequestId?: number | null;
  approvalError?: string | null;
  decidedBy?: number | null;
  decidedAt?: Date | null;
  rejectionReason?: string | null;
  activatedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type WireChangeRequestCreationAttributes = Optional<
  WireChangeRequestAttributes,
  | 'id'
  | 'previousBankAccountId'
  | 'status'
  | 'callbackAttempts'
  | 'callbackVerifiedBy'
  | 'callbackVerifiedAt'
  | 'approvalRequestId'
  | 'approvalError'
  | 'decidedBy'
  | 'decidedAt'
  | 'rejectionReason'
  | 'activatedAt'
  | 'createdAt'
  | 'updatedAt'
>;

class WireChangeRequest
  extends Model<WireChangeRequestAttributes, WireChangeRequestCreationAttributes>
  implements WireChangeRequestAttributes {
  public id!: number;
  public investorEntityId!: number;
  public currency!: string;
  public newBankAccountId!: number;
  public previousBankAccountId?: number | null;
  public requestedBy!: number;
  public requestSource!: 'lp' | 'gp';
  public reason!: string;
  public status!: WireChangeStatus;
  public contactsOnFile!: ContactOnFile[];
  public callbackAttempts!: CallbackAttempt[];
  public callbackVerifiedBy?: number | null;
  public callbackVerifiedAt?: Date | null;
  public approvalRequestId?: number | null;
  public approvalError?: string | null;
  public decidedBy?: number | null;
  public decidedAt?: Date | null;
  public rejectionReason?: string | null;
  public activatedAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    WireChangeRequest.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
    WireChangeRequest.belongsTo(models.InvestorBankAccount, { foreignKey: 'newBankAccountId', as: 'newBankAccount' });
    WireChangeRequest.belongsTo(models.InvestorBankAccount, { foreignKey: 'previousBankAccountId', as: 'previousBankAccount' });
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

WireChangeRequest.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorEntities', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    currency: { type: DataTypes.CHAR(3), allowNull: false },
    newBankAccountId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorBankAccounts', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    previousBankAccountId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'InvestorBankAccounts', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    requestedBy: { ...userRef(), allowNull: false, onDelete: 'NO ACTION' },
    requestSource: { type: DataTypes.ENUM('lp', 'gp'), allowNull: false },
    reason: { type: DataTypes.STRING(1000), allowNull: false },
    status: { type: DataTypes.ENUM(...WIRE_CHANGE_STATUSES), allowNull: false, defaultValue: 'pending_callback' },
    contactsOnFile: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    callbackAttempts: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    callbackVerifiedBy: userRef(),
    callbackVerifiedAt: { type: DataTypes.DATE, allowNull: true },
    approvalRequestId: { type: DataTypes.INTEGER, allowNull: true },
    approvalError: { type: DataTypes.TEXT, allowNull: true },
    decidedBy: userRef(),
    decidedAt: { type: DataTypes.DATE, allowNull: true },
    rejectionReason: { type: DataTypes.STRING(1000), allowNull: true },
    activatedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    modelName: 'WireChangeRequest',
    tableName: 'WireChangeRequests',
    underscored: true,
    indexes: [
      { name: 'wire_change_requests_investor_idx', fields: ['investor_entity_id', 'currency'] },
      { name: 'wire_change_requests_status_idx', fields: ['status'] },
      // One open change per investor and currency: two racing requests cannot both be in flight.
      {
        name: 'wire_change_requests_one_open_uidx',
        unique: true,
        fields: ['investor_entity_id', 'currency'],
        where: { status: OPEN_WIRE_CHANGE_STATUSES },
      },
    ],
  },
);

export default WireChangeRequest;
