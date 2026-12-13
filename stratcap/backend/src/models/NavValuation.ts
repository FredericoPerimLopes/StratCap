import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export type NavFrequency = 'daily' | 'weekly' | 'monthly' | 'quarterly';
export type NavValuationStatus = 'draft' | 'struck' | 'finalized';

export const NAV_FREQUENCIES: NavFrequency[] = ['daily', 'weekly', 'monthly', 'quarterly'];
export const NAV_VALUATION_STATUSES: NavValuationStatus[] = ['draft', 'struck', 'finalized'];

export interface NavValuationAttributes {
  id: number;
  fundId: number;
  shareClassId: number;
  valuationDate: Date | string;
  frequency: NavFrequency;
  grossAssetValue: string;
  liabilities: string;
  managementFeeAccrued: string;
  performanceFeeAccrued: string;
  netAssetValue: string;
  totalShares: string;
  navPerShare: string;
  grossReturnPct: string;
  netReturnPct: string;
  longExposure?: string | null;
  shortExposure?: string | null;
  marginRequirement?: string | null;
  status: NavValuationStatus;
  notes?: string | null;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface NavValuationCreationAttributes
  extends Optional<
    NavValuationAttributes,
    | 'id'
    | 'frequency'
    | 'liabilities'
    | 'managementFeeAccrued'
    | 'performanceFeeAccrued'
    | 'grossReturnPct'
    | 'netReturnPct'
    | 'status'
    | 'createdAt'
    | 'updatedAt'
  > {}

const decimalGetter = (field: keyof NavValuationAttributes, nullable = false) =>
  function (this: Model): string | null {
    const value = this.getDataValue(field as any);
    if (value === null || value === undefined) return nullable ? null : '0';
    return value.toString();
  };

class NavValuation
  extends Model<NavValuationAttributes, NavValuationCreationAttributes>
  implements NavValuationAttributes {
  public id!: number;
  public fundId!: number;
  public shareClassId!: number;
  public valuationDate!: Date | string;
  public frequency!: NavFrequency;
  public grossAssetValue!: string;
  public liabilities!: string;
  public managementFeeAccrued!: string;
  public performanceFeeAccrued!: string;
  public netAssetValue!: string;
  public totalShares!: string;
  public navPerShare!: string;
  public grossReturnPct!: string;
  public netReturnPct!: string;
  public longExposure?: string | null;
  public shortExposure?: string | null;
  public marginRequirement?: string | null;
  public status!: NavValuationStatus;
  public notes?: string | null;
  public metadata?: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    NavValuation.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    if (models.HedgeShareClass) {
      NavValuation.belongsTo(models.HedgeShareClass, { foreignKey: 'shareClassId', as: 'shareClass' });
    }
  }
}

NavValuation.init(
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
      onDelete: 'CASCADE',
    },
    valuationDate: { type: DataTypes.DATE, allowNull: false },
    frequency: {
      type: DataTypes.ENUM(...NAV_FREQUENCIES),
      allowNull: false,
      defaultValue: 'monthly',
    },
    grossAssetValue: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get: decimalGetter('grossAssetValue'),
    },
    liabilities: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('liabilities'),
    },
    managementFeeAccrued: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('managementFeeAccrued'),
    },
    performanceFeeAccrued: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('performanceFeeAccrued'),
    },
    netAssetValue: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get: decimalGetter('netAssetValue'),
    },
    totalShares: {
      type: DataTypes.DECIMAL(20, 6),
      allowNull: false,
      get: decimalGetter('totalShares'),
    },
    navPerShare: {
      type: DataTypes.DECIMAL(18, 6),
      allowNull: false,
      get: decimalGetter('navPerShare'),
    },
    grossReturnPct: {
      type: DataTypes.DECIMAL(10, 6),
      allowNull: false,
      defaultValue: '0.000000',
      get: decimalGetter('grossReturnPct'),
    },
    netReturnPct: {
      type: DataTypes.DECIMAL(10, 6),
      allowNull: false,
      defaultValue: '0.000000',
      get: decimalGetter('netReturnPct'),
    },
    longExposure: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: true,
      get: decimalGetter('longExposure', true),
    },
    shortExposure: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: true,
      get: decimalGetter('shortExposure', true),
    },
    marginRequirement: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: true,
      get: decimalGetter('marginRequirement', true),
    },
    status: {
      type: DataTypes.ENUM(...NAV_VALUATION_STATUSES),
      allowNull: false,
      defaultValue: 'struck',
    },
    notes: { type: DataTypes.TEXT, allowNull: true },
    metadata: { type: DataTypes.JSONB, allowNull: true, defaultValue: {} },
  },
  {
    sequelize,
    modelName: 'NavValuation',
    tableName: 'NavValuations',
    indexes: [{ fields: ['fund_id'] }, { fields: ['share_class_id', 'valuation_date'] }],
  }
);

export default NavValuation;
export { NavValuation };
