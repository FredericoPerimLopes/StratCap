import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/** Maker-checker policy for one action type (see services/governance/approvalService.ts). */
export interface ApprovalPolicyAttributes {
  id: number;
  actionType: string;
  description?: string | null;
  enabled: boolean;
  /** Mandatory policies (new money-movement features) can never be disabled or given a threshold. */
  mandatory: boolean;
  /** Amounts strictly below this run without approval; null = every amount needs approval. */
  thresholdAmount?: string | null;
  approverRoles: string[];
  requiredApprovals: number;
  expiryHours: number;
  updatedBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type ApprovalPolicyCreationAttributes = Optional<
  ApprovalPolicyAttributes,
  'id' | 'enabled' | 'mandatory' | 'approverRoles' | 'requiredApprovals' | 'expiryHours'
>;

class ApprovalPolicy extends Model<ApprovalPolicyAttributes, ApprovalPolicyCreationAttributes> implements ApprovalPolicyAttributes {
  public id!: number;
  public actionType!: string;
  public description?: string | null;
  public enabled!: boolean;
  public mandatory!: boolean;
  public thresholdAmount?: string | null;
  public approverRoles!: string[];
  public requiredApprovals!: number;
  public expiryHours!: number;
  public updatedBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

ApprovalPolicy.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    actionType: { type: DataTypes.STRING(64), allowNull: false, unique: 'approval_policies_action_type_uidx' },
    description: { type: DataTypes.STRING(255), allowNull: true },
    enabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    mandatory: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    thresholdAmount: { type: DataTypes.DECIMAL(20, 2), allowNull: true },
    approverRoles: { type: DataTypes.JSONB, allowNull: false, defaultValue: ['admin', 'manager'] },
    requiredApprovals: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
    expiryHours: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 72 },
    updatedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
  },
  {
    sequelize,
    modelName: 'ApprovalPolicy',
    tableName: 'ApprovalPolicies',
    timestamps: true,
    underscored: true,
  },
);

export default ApprovalPolicy;
