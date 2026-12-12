import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export type CrystallizationFrequency = 'monthly' | 'quarterly' | 'annually' | 'on_redemption';
export type HedgeShareClassStatus = 'active' | 'closed' | 'soft_closed';

export const CRYSTALLIZATION_FREQUENCIES: CrystallizationFrequency[] = ['monthly', 'quarterly', 'annually', 'on_redemption'];
export const HEDGE_SHARE_CLASS_STATUSES: HedgeShareClassStatus[] = ['active', 'closed', 'soft_closed'];

export interface HedgeShareClassAttributes {
  id: number;
  fundId: number;
  name: string;
  code: string;
  currency: string;
  managementFeeRate: string;
  performanceFeeRate: string;
  hurdleRate: string;
  highWaterMarkEnabled: boolean;
  lockUpMonths: number;
  noticePeriodDays: number;
  investorGatePct?: string | null;
  fundGatePct?: string | null;
  sidePocketEligible: boolean;
  crystallizationFrequency: CrystallizationFrequency;
  initialNavPerShare: string;
  currentNavPerShare: string;
  totalShares: string;
  totalNav: string;
  status: HedgeShareClassStatus;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface HedgeShareClassCreationAttributes
  extends Optional<
    HedgeShareClassAttributes,
    | 'id'
    | 'currency'
    | 'managementFeeRate'
    | 'performanceFeeRate'
    | 'hurdleRate'
    | 'highWaterMarkEnabled'
    | 'lockUpMonths'
    | 'noticePeriodDays'
    | 'sidePocketEligible'
    | 'crystallizationFrequency'
    | 'initialNavPerShare'
    | 'currentNavPerShare'
    | 'totalShares'
    | 'totalNav'
    | 'status'
    | 'createdAt'
    | 'updatedAt'
  > {}

const decimalGetter = (field: keyof HedgeShareClassAttributes, nullable = false) =>
  function (this: Model): string | null {
    const value = this.getDataValue(field as any);
    if (value === null || value === undefined) return nullable ? null : '0';
    return value.toString();
  };

class HedgeShareClass
  extends Model<HedgeShareClassAttributes, HedgeShareClassCreationAttributes>
  implements HedgeShareClassAttributes {
  public id!: number;
  public fundId!: number;
  public name!: string;
  public code!: string;
  public currency!: string;
  public managementFeeRate!: string;
  public performanceFeeRate!: string;
  public hurdleRate!: string;
  public highWaterMarkEnabled!: boolean;
  public lockUpMonths!: number;
  public noticePeriodDays!: number;
  public investorGatePct?: string | null;
  public fundGatePct?: string | null;
  public sidePocketEligible!: boolean;
  public crystallizationFrequency!: CrystallizationFrequency;
  public initialNavPerShare!: string;
  public currentNavPerShare!: string;
  public totalShares!: string;
  public totalNav!: string;
  public status!: HedgeShareClassStatus;
  public metadata?: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    HedgeShareClass.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    if (models.NavValuation) {
      HedgeShareClass.hasMany(models.NavValuation, { foreignKey: 'shareClassId', as: 'navValuations' });
    }
    if (models.SubscriptionRedemption) {
      HedgeShareClass.hasMany(models.SubscriptionRedemption, { foreignKey: 'shareClassId', as: 'orders' });
    }
    if (models.InvestorHighWaterMark) {
      HedgeShareClass.hasMany(models.InvestorHighWaterMark, { foreignKey: 'shareClassId', as: 'highWaterMarks' });
    }
  }
}

HedgeShareClass.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    name: { type: DataTypes.STRING, allowNull: false },
    code: { type: DataTypes.STRING, allowNull: false },
    currency: { type: DataTypes.STRING(3), allowNull: false, defaultValue: 'USD' },
    managementFeeRate: {
      type: DataTypes.DECIMAL(6, 4),
      allowNull: false,
      defaultValue: '0.0200',
      get: decimalGetter('managementFeeRate'),
    },
    performanceFeeRate: {
      type: DataTypes.DECIMAL(6, 4),
      allowNull: false,
      defaultValue: '0.2000',
      get: decimalGetter('performanceFeeRate'),
    },
    hurdleRate: {
      type: DataTypes.DECIMAL(6, 4),
      allowNull: false,
      defaultValue: '0.0000',
      get: decimalGetter('hurdleRate'),
    },
    highWaterMarkEnabled: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    lockUpMonths: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    noticePeriodDays: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 30 },
    investorGatePct: {
      type: DataTypes.DECIMAL(6, 4),
      allowNull: true,
      get: decimalGetter('investorGatePct', true),
    },
    fundGatePct: {
      type: DataTypes.DECIMAL(6, 4),
      allowNull: true,
      get: decimalGetter('fundGatePct', true),
    },
    sidePocketEligible: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    crystallizationFrequency: {
      type: DataTypes.ENUM(...CRYSTALLIZATION_FREQUENCIES),
      allowNull: false,
      defaultValue: 'annually',
    },
    initialNavPerShare: {
      type: DataTypes.DECIMAL(18, 6),
      allowNull: false,
      defaultValue: '100.000000',
      get: decimalGetter('initialNavPerShare'),
    },
    currentNavPerShare: {
      type: DataTypes.DECIMAL(18, 6),
      allowNull: false,
      defaultValue: '100.000000',
      get: decimalGetter('currentNavPerShare'),
    },
    totalShares: {
      type: DataTypes.DECIMAL(20, 6),
      allowNull: false,
      defaultValue: '0.000000',
      get: decimalGetter('totalShares'),
    },
    totalNav: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('totalNav'),
    },
    status: {
      type: DataTypes.ENUM(...HEDGE_SHARE_CLASS_STATUSES),
      allowNull: false,
      defaultValue: 'active',
    },
    metadata: { type: DataTypes.JSONB, allowNull: true, defaultValue: {} },
  },
  {
    sequelize,
    modelName: 'HedgeShareClass',
    tableName: 'HedgeShareClasses',
    indexes: [{ fields: ['fund_id'] }],
  }
);

export default HedgeShareClass;
export { HedgeShareClass };
