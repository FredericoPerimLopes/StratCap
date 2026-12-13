import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const APPROVAL_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
  'expired',
  'executed',
  'failed',
] as const;
export type ApprovalRequestStatus = (typeof APPROVAL_REQUEST_STATUSES)[number];

export interface ApprovalDecision {
  userId: number;
  role: string;
  decision: 'approved' | 'rejected' | 'cancelled';
  comment?: string | null;
  at: string;
  /** Hash of the payload the decider saw; execution refuses if it differs from the stored one. */
  payloadHash: string;
}

export interface ApprovalRequestAttributes {
  id: number;
  actionType: string;
  /** Policy that governed the request (an action may share another action's policy). */
  policyKey: string;
  entityType: string;
  entityId: string;
  fundId?: number | null;
  amount?: string | null;
  summary: string;
  payload: Record<string, unknown>;
  payloadHash: string;
  makerId: number;
  status: ApprovalRequestStatus;
  requiredApprovals: number;
  approverRoles: string[];
  decisions: ApprovalDecision[];
  executionResult?: unknown;
  executionError?: string | null;
  expiresAt: Date;
  decidedAt?: Date | null;
  executedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type ApprovalRequestCreationAttributes = Optional<
  ApprovalRequestAttributes,
  'id' | 'status' | 'decisions' | 'executionResult' | 'executionError' | 'decidedAt' | 'executedAt'
>;

class ApprovalRequest
  extends Model<ApprovalRequestAttributes, ApprovalRequestCreationAttributes>
  implements ApprovalRequestAttributes {
  public id!: number;
  public actionType!: string;
  public policyKey!: string;
  public entityType!: string;
  public entityId!: string;
  public fundId?: number | null;
  public amount?: string | null;
  public summary!: string;
  public payload!: Record<string, unknown>;
  public payloadHash!: string;
  public makerId!: number;
  public status!: ApprovalRequestStatus;
  public requiredApprovals!: number;
  public approverRoles!: string[];
  public decisions!: ApprovalDecision[];
  public executionResult?: unknown;
  public executionError?: string | null;
  public expiresAt!: Date;
  public decidedAt?: Date | null;
  public executedAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    ApprovalRequest.belongsTo(models.User, { foreignKey: 'makerId', as: 'maker' });
    ApprovalRequest.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
  }
}

ApprovalRequest.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    actionType: { type: DataTypes.STRING(64), allowNull: false },
    policyKey: { type: DataTypes.STRING(64), allowNull: false },
    entityType: { type: DataTypes.STRING(64), allowNull: false },
    entityId: { type: DataTypes.STRING(64), allowNull: false },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Funds', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
    amount: { type: DataTypes.DECIMAL(20, 2), allowNull: true },
    summary: { type: DataTypes.STRING(500), allowNull: false },
    payload: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    payloadHash: { type: DataTypes.STRING(64), allowNull: false },
    makerId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Users', key: 'id' },
      onDelete: 'NO ACTION',
      onUpdate: 'CASCADE',
    },
    status: {
      type: DataTypes.ENUM(...APPROVAL_REQUEST_STATUSES),
      allowNull: false,
      defaultValue: 'pending',
    },
    requiredApprovals: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    approverRoles: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    decisions: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    executionResult: { type: DataTypes.JSONB, allowNull: true },
    executionError: { type: DataTypes.TEXT, allowNull: true },
    expiresAt: { type: DataTypes.DATE, allowNull: false },
    decidedAt: { type: DataTypes.DATE, allowNull: true },
    executedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    modelName: 'ApprovalRequest',
    tableName: 'ApprovalRequests',
    timestamps: true,
    underscored: true,
    indexes: [
      { name: 'approval_requests_status_idx', fields: ['status'] },
      { name: 'approval_requests_maker_id_idx', fields: ['maker_id'] },
      { name: 'approval_requests_fund_id_idx', fields: ['fund_id'] },
      { name: 'approval_requests_entity_idx', fields: ['entity_type', 'entity_id'] },
      // At most one open request per action and entity, even when two makers submit at once.
      {
        name: 'approval_requests_open_uidx',
        unique: true,
        fields: ['action_type', 'entity_type', 'entity_id'],
        where: { status: 'pending' },
      },
    ],
  },
);

export default ApprovalRequest;
