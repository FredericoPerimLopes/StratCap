import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const PROPERTY_TYPES = ['multifamily', 'office', 'industrial', 'retail', 'hospitality', 'mixed_use', 'land', 'other'] as const;
export type PropertyType = typeof PROPERTY_TYPES[number];
export const PROPERTY_STATUSES = ['pipeline', 'stabilized', 'value_add', 'development', 'under_contract', 'exited'] as const;
export type PropertyStatus = typeof PROPERTY_STATUSES[number];

export interface RealEstatePropertyAttributes {
  id: number;
  fundId: number;
  investmentId?: number | null;
  name: string;
  code: string;
  spvEntityName?: string | null;
  propertyType: PropertyType;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country: string;
  acquisitionDate?: Date | null;
  status: PropertyStatus;
  squareFootage?: string | null;
  unitCount?: number | null;
  occupancyRate?: string | null;
  ownershipPercentage: string;
  purchasePrice: string;
  capexBudget: string;
  capexSpent: string;
  currentValuation: string;
  grossPotentialRent: string;
  operatingExpenses: string;
  annualNoi: string;
  capRate?: string | null;
  ltv?: string | null;
  dscr?: string | null;
  debtYield?: string | null;
  jvStructure: Record<string, any>;
  promoteTerms: Record<string, any>;
  metadata: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export type RealEstatePropertyCreationAttributes = Optional<
  RealEstatePropertyAttributes,
  | 'id' | 'investmentId' | 'spvEntityName' | 'address' | 'city' | 'state' | 'country' | 'acquisitionDate'
  | 'status' | 'squareFootage' | 'unitCount' | 'occupancyRate' | 'ownershipPercentage' | 'capexBudget'
  | 'capexSpent' | 'grossPotentialRent' | 'operatingExpenses' | 'annualNoi' | 'capRate' | 'ltv' | 'dscr'
  | 'debtYield' | 'jvStructure' | 'promoteTerms' | 'metadata' | 'createdAt' | 'updatedAt'
>;

class RealEstateProperty
  extends Model<RealEstatePropertyAttributes, RealEstatePropertyCreationAttributes>
  implements RealEstatePropertyAttributes {
  public id!: number;
  public fundId!: number;
  public investmentId?: number | null;
  public name!: string;
  public code!: string;
  public spvEntityName?: string | null;
  public propertyType!: PropertyType;
  public address?: string | null;
  public city?: string | null;
  public state?: string | null;
  public country!: string;
  public acquisitionDate?: Date | null;
  public status!: PropertyStatus;
  public squareFootage?: string | null;
  public unitCount?: number | null;
  public occupancyRate?: string | null;
  public ownershipPercentage!: string;
  public purchasePrice!: string;
  public capexBudget!: string;
  public capexSpent!: string;
  public currentValuation!: string;
  public grossPotentialRent!: string;
  public operatingExpenses!: string;
  public annualNoi!: string;
  public capRate?: string | null;
  public ltv?: string | null;
  public dscr?: string | null;
  public debtYield?: string | null;
  public jvStructure!: Record<string, any>;
  public promoteTerms!: Record<string, any>;
  public metadata!: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public readonly fund?: any;
  public readonly investment?: any;
  public readonly debts?: any[];

  public static associate(models: any): void {
    RealEstateProperty.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    if (models.Investment) {
      RealEstateProperty.belongsTo(models.Investment, { foreignKey: 'investmentId', as: 'investment' });
    }
    if (models.PropertyDebt) {
      RealEstateProperty.hasMany(models.PropertyDebt, { foreignKey: 'propertyId', as: 'debts' });
    }
  }
}

/** DECIMAL columns come back from pg as strings; keep them strings (never floats). */
const decimalField = (precision: number, scale: number, field: string, opts: { allowNull?: boolean; defaultValue?: string } = {}) => ({
  type: DataTypes.DECIMAL(precision, scale),
  allowNull: opts.allowNull ?? false,
  ...(opts.defaultValue !== undefined ? { defaultValue: opts.defaultValue } : {}),
  get(this: any) {
    const value = this.getDataValue(field);
    if (value === null || value === undefined) return opts.allowNull ? null : (opts.defaultValue ?? '0');
    return value.toString();
  },
});

RealEstateProperty.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    investmentId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Investments', key: 'id' },
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
      validate: { notEmpty: true },
    },
    code: {
      type: DataTypes.STRING,
      allowNull: false,
      validate: { notEmpty: true },
    },
    spvEntityName: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    propertyType: {
      type: DataTypes.ENUM(...PROPERTY_TYPES),
      allowNull: false,
    },
    address: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    city: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    state: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    country: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'US',
    },
    acquisitionDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM(...PROPERTY_STATUSES),
      allowNull: false,
      defaultValue: 'stabilized',
    },
    squareFootage: decimalField(14, 2, 'squareFootage', { allowNull: true }),
    unitCount: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    occupancyRate: decimalField(6, 4, 'occupancyRate', { allowNull: true }),
    ownershipPercentage: decimalField(7, 4, 'ownershipPercentage', { defaultValue: '1.0000' }),
    purchasePrice: decimalField(20, 2, 'purchasePrice'),
    capexBudget: decimalField(20, 2, 'capexBudget', { defaultValue: '0.00' }),
    capexSpent: decimalField(20, 2, 'capexSpent', { defaultValue: '0.00' }),
    currentValuation: decimalField(20, 2, 'currentValuation'),
    grossPotentialRent: decimalField(20, 2, 'grossPotentialRent', { defaultValue: '0.00' }),
    operatingExpenses: decimalField(20, 2, 'operatingExpenses', { defaultValue: '0.00' }),
    annualNoi: decimalField(20, 2, 'annualNoi', { defaultValue: '0.00' }),
    capRate: decimalField(8, 6, 'capRate', { allowNull: true }),
    ltv: decimalField(8, 6, 'ltv', { allowNull: true }),
    dscr: decimalField(10, 4, 'dscr', { allowNull: true }),
    debtYield: decimalField(8, 6, 'debtYield', { allowNull: true }),
    jvStructure: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    promoteTerms: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'RealEstateProperty',
    tableName: 'RealEstateProperties',
    underscored: true,
    indexes: [
      { unique: true, fields: ['fund_id', 'code'] },
      { fields: ['fund_id'] },
      { fields: ['investment_id'] },
      { fields: ['status'] },
    ],
  }
);

export default RealEstateProperty;
export { RealEstateProperty };
