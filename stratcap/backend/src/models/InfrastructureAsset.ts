import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';

export const INFRASTRUCTURE_SECTORS = [
  'renewable_energy',
  'transport',
  'digital',
  'utilities',
  'social',
  'midstream',
] as const;
export type InfrastructureSector = typeof INFRASTRUCTURE_SECTORS[number];

export const INFRASTRUCTURE_STATUSES = [
  'development',
  'construction',
  'operational',
  'exited',
] as const;
export type InfrastructureStatus = typeof INFRASTRUCTURE_STATUSES[number];

export interface InfrastructureAssetAttributes {
  id: number;
  fundId: number;
  assetCode: string;
  name: string;
  sector: InfrastructureSector;
  country: string;
  currency: string;
  acquisitionDate: string;
  concessionExpiryDate?: string | null;
  ownershipPercentage: string;
  acquisitionCost: string;
  currentValuation: string;
  annualRevenue: string;
  annualOpex: string;
  annualCapex: string;
  annualDebtService: string;
  inflationLinked: boolean;
  inflationIndex?: string | null;
  capacityMw?: string | null;
  availabilityRate?: string | null;
  contractedRevenuePct?: string | null;
  esgMetrics?: Record<string, any> | null;
  status: InfrastructureStatus;
  notes?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type InfrastructureAssetCreationAttributes = Optional<
  InfrastructureAssetAttributes,
  | 'id'
  | 'sector'
  | 'country'
  | 'currency'
  | 'concessionExpiryDate'
  | 'ownershipPercentage'
  | 'annualRevenue'
  | 'annualOpex'
  | 'annualCapex'
  | 'annualDebtService'
  | 'inflationLinked'
  | 'inflationIndex'
  | 'capacityMw'
  | 'availabilityRate'
  | 'contractedRevenuePct'
  | 'esgMetrics'
  | 'status'
  | 'notes'
  | 'createdAt'
  | 'updatedAt'
>;

const decField = (
  precision: number,
  scale: number,
  name: string,
  opts: { allowNull?: boolean; defaultValue?: string } = {}
) => ({
  type: DataTypes.DECIMAL(precision, scale),
  allowNull: opts.allowNull ?? false,
  ...(opts.defaultValue !== undefined ? { defaultValue: opts.defaultValue } : {}),
  get(this: Model) {
    const val = this.getDataValue(name);
    return val === null || val === undefined ? null : val.toString();
  },
  set(this: Model, val: string | number | Decimal | null | undefined) {
    if (val === null || val === undefined || val === '') {
      this.setDataValue(name, opts.allowNull ? null : (opts.defaultValue ?? '0'));
      return;
    }
    this.setDataValue(name, new Decimal(val).toString());
  },
});

class InfrastructureAsset
  extends Model<InfrastructureAssetAttributes, InfrastructureAssetCreationAttributes>
  implements InfrastructureAssetAttributes {
  public id!: number;
  public fundId!: number;
  public assetCode!: string;
  public name!: string;
  public sector!: InfrastructureSector;
  public country!: string;
  public currency!: string;
  public acquisitionDate!: string;
  public concessionExpiryDate?: string | null;
  public ownershipPercentage!: string;
  public acquisitionCost!: string;
  public currentValuation!: string;
  public annualRevenue!: string;
  public annualOpex!: string;
  public annualCapex!: string;
  public annualDebtService!: string;
  public inflationLinked!: boolean;
  public inflationIndex?: string | null;
  public capacityMw?: string | null;
  public availabilityRate?: string | null;
  public contractedRevenuePct?: string | null;
  public esgMetrics?: Record<string, any> | null;
  public status!: InfrastructureStatus;
  public notes?: string | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    InfrastructureAsset.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
  }
}

InfrastructureAsset.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    assetCode: { type: DataTypes.STRING(50), allowNull: false },
    name: { type: DataTypes.STRING(255), allowNull: false },
    sector: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'renewable_energy' },
    country: {
      type: DataTypes.STRING(3),
      allowNull: false,
      defaultValue: 'US',
      set(val: string) {
        this.setDataValue('country', String(val || 'US').trim().toUpperCase());
      },
    },
    currency: {
      type: DataTypes.STRING(3),
      allowNull: false,
      defaultValue: 'USD',
      set(val: string) {
        this.setDataValue('currency', String(val || 'USD').trim().toUpperCase());
      },
    },
    acquisitionDate: { type: DataTypes.DATEONLY, allowNull: false },
    concessionExpiryDate: { type: DataTypes.DATEONLY, allowNull: true },
    ownershipPercentage: decField(7, 4, 'ownershipPercentage', { defaultValue: '1.0000' }),
    acquisitionCost: decField(20, 2, 'acquisitionCost'),
    currentValuation: decField(20, 2, 'currentValuation'),
    annualRevenue: decField(20, 2, 'annualRevenue', { defaultValue: '0.00' }),
    annualOpex: decField(20, 2, 'annualOpex', { defaultValue: '0.00' }),
    annualCapex: decField(20, 2, 'annualCapex', { defaultValue: '0.00' }),
    annualDebtService: decField(20, 2, 'annualDebtService', { defaultValue: '0.00' }),
    inflationLinked: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    inflationIndex: { type: DataTypes.STRING(30), allowNull: true, defaultValue: 'CPI' },
    capacityMw: decField(14, 2, 'capacityMw', { allowNull: true }),
    availabilityRate: decField(7, 4, 'availabilityRate', { allowNull: true }),
    contractedRevenuePct: decField(7, 4, 'contractedRevenuePct', { allowNull: true }),
    esgMetrics: { type: DataTypes.JSONB, allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'operational' },
    notes: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    modelName: 'InfrastructureAsset',
    tableName: 'InfrastructureAssets',
    underscored: true,
    indexes: [
      { unique: true, fields: ['fund_id', 'asset_code'] },
      { fields: ['fund_id', 'sector'] },
    ],
  }
);

export default InfrastructureAsset;
export { InfrastructureAsset };
