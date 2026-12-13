import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export type HedgeOrderType = 'subscription' | 'redemption' | 'side_pocket_transfer';
export type HedgeOrderStatus = 'pending' | 'approved' | 'gated' | 'settled' | 'rejected' | 'cancelled';

export const HEDGE_ORDER_TYPES: HedgeOrderType[] = ['subscription', 'redemption', 'side_pocket_transfer'];
export const HEDGE_ORDER_STATUSES: HedgeOrderStatus[] = ['pending', 'approved', 'gated', 'settled', 'rejected', 'cancelled'];

export interface SubscriptionRedemptionAttributes {
  id: number;
  fundId: number;
  shareClassId: number;
  investorEntityId: number;
  orderType: HedgeOrderType;
  seriesCode?: string | null;
  requestDate: Date | string;
  settlementDate: Date | string;
  requestedAmount: string;
  approvedAmount: string;
  gatedAmount: string;
  navPerShare?: string | null;
  shares: string;
  status: HedgeOrderStatus;
  waiveLockUp: boolean;
  lockUpExpiryDate?: Date | string | null;
  notes?: string | null;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SubscriptionRedemptionCreationAttributes
  extends Optional<
    SubscriptionRedemptionAttributes,
    'id' | 'approvedAmount' | 'gatedAmount' | 'shares' | 'status' | 'waiveLockUp' | 'createdAt' | 'updatedAt'
  > {}

const decimalGetter = (field: keyof SubscriptionRedemptionAttributes, nullable = false) =>
  function (this: Model): string | null {
    const value = this.getDataValue(field as any);
    if (value === null || value === undefined) return nullable ? null : '0';
    return value.toString();
  };

class SubscriptionRedemption
  extends Model<SubscriptionRedemptionAttributes, SubscriptionRedemptionCreationAttributes>
  implements SubscriptionRedemptionAttributes {
  public id!: number;
  public fundId!: number;
  public shareClassId!: number;
  public investorEntityId!: number;
  public orderType!: HedgeOrderType;
  public seriesCode?: string | null;
  public requestDate!: Date | string;
  public settlementDate!: Date | string;
  public requestedAmount!: string;
  public approvedAmount!: string;
  public gatedAmount!: string;
  public navPerShare?: string | null;
  public shares!: string;
  public status!: HedgeOrderStatus;
  public waiveLockUp!: boolean;
  public lockUpExpiryDate?: Date | string | null;
  public notes?: string | null;
  public metadata?: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    SubscriptionRedemption.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    if (models.HedgeShareClass) {
      SubscriptionRedemption.belongsTo(models.HedgeShareClass, { foreignKey: 'shareClassId', as: 'shareClass' });
    }
    if (models.InvestorEntity) {
      SubscriptionRedemption.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
    }
  }
}

SubscriptionRedemption.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    shareClassId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'HedgeShareClasses', key: 'id' },
    },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorEntities', key: 'id' },
    },
    orderType: { type: DataTypes.ENUM(...HEDGE_ORDER_TYPES), allowNull: false },
    seriesCode: { type: DataTypes.STRING, allowNull: true },
    requestDate: { type: DataTypes.DATE, allowNull: false },
    settlementDate: { type: DataTypes.DATE, allowNull: false },
    requestedAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get: decimalGetter('requestedAmount'),
    },
    approvedAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('approvedAmount'),
    },
    gatedAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('gatedAmount'),
    },
    navPerShare: {
      type: DataTypes.DECIMAL(18, 6),
      allowNull: true,
      get: decimalGetter('navPerShare', true),
    },
    shares: {
      type: DataTypes.DECIMAL(20, 6),
      allowNull: false,
      defaultValue: '0.000000',
      get: decimalGetter('shares'),
    },
    status: {
      type: DataTypes.ENUM(...HEDGE_ORDER_STATUSES),
      allowNull: false,
      defaultValue: 'settled',
    },
    waiveLockUp: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    lockUpExpiryDate: { type: DataTypes.DATE, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    metadata: { type: DataTypes.JSONB, allowNull: true, defaultValue: {} },
  },
  {
    sequelize,
    modelName: 'SubscriptionRedemption',
    tableName: 'SubscriptionRedemptions',
    indexes: [
      { fields: ['fund_id'] },
      { fields: ['share_class_id'] },
      { fields: ['investor_entity_id'] },
    ],
  }
);

export default SubscriptionRedemption;
export { SubscriptionRedemption };
