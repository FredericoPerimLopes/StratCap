import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const LOAN_TYPES = ['senior_mortgage', 'construction', 'mezzanine', 'bridge', 'preferred_equity'] as const;
export type LoanType = typeof LOAN_TYPES[number];
export const RATE_TYPES = ['fixed', 'floating'] as const;
export type RateType = typeof RATE_TYPES[number];
export const DEBT_STATUSES = ['active', 'drawn', 'paid_off', 'defaulted'] as const;
export type DebtStatus = typeof DEBT_STATUSES[number];

export interface DrawScheduleEntry {
  date: string;
  amount: string;
  description?: string | null;
  capexCategory?: string | null;
  balanceAfter: string;
}

export interface PropertyDebtAttributes {
  id: number;
  propertyId: number;
  fundId: number;
  lender: string;
  loanNumber?: string | null;
  loanType: LoanType;
  rateType: RateType;
  interestRate: string;
  spread?: string | null;
  originationDate: Date;
  maturityDate: Date;
  originalPrincipal: string;
  currentBalance: string;
  committedAmount: string;
  amortizationMonths?: number | null;
  ioPeriodMonths: number;
  annualDebtService: string;
  minDscrCovenant?: string | null;
  maxLtvCovenant?: string | null;
  status: DebtStatus;
  drawSchedule: DrawScheduleEntry[];
  metadata: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PropertyDebtCreationAttributes = Optional<
  PropertyDebtAttributes,
  | 'id' | 'loanNumber' | 'rateType' | 'spread' | 'amortizationMonths' | 'ioPeriodMonths' | 'annualDebtService'
  | 'minDscrCovenant' | 'maxLtvCovenant' | 'status' | 'drawSchedule' | 'metadata' | 'createdAt' | 'updatedAt'
>;

class PropertyDebt extends Model<PropertyDebtAttributes, PropertyDebtCreationAttributes> implements PropertyDebtAttributes {
  public id!: number;
  public propertyId!: number;
  public fundId!: number;
  public lender!: string;
  public loanNumber?: string | null;
  public loanType!: LoanType;
  public rateType!: RateType;
  public interestRate!: string;
  public spread?: string | null;
  public originationDate!: Date;
  public maturityDate!: Date;
  public originalPrincipal!: string;
  public currentBalance!: string;
  public committedAmount!: string;
  public amortizationMonths?: number | null;
  public ioPeriodMonths!: number;
  public annualDebtService!: string;
  public minDscrCovenant?: string | null;
  public maxLtvCovenant?: string | null;
  public status!: DebtStatus;
  public drawSchedule!: DrawScheduleEntry[];
  public metadata!: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public readonly property?: any;
  public readonly fund?: any;

  public static associate(models: any): void {
    if (models.RealEstateProperty) {
      PropertyDebt.belongsTo(models.RealEstateProperty, { foreignKey: 'propertyId', as: 'property' });
    }
    PropertyDebt.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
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

PropertyDebt.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    propertyId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'RealEstateProperties', key: 'id' },
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    lender: {
      type: DataTypes.STRING,
      allowNull: false,
      validate: { notEmpty: true },
    },
    loanNumber: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    loanType: {
      type: DataTypes.ENUM(...LOAN_TYPES),
      allowNull: false,
    },
    rateType: {
      type: DataTypes.ENUM(...RATE_TYPES),
      allowNull: false,
      defaultValue: 'fixed',
    },
    interestRate: decimalField(8, 6, 'interestRate'),
    spread: decimalField(8, 6, 'spread', { allowNull: true }),
    originationDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    maturityDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    originalPrincipal: decimalField(20, 2, 'originalPrincipal'),
    currentBalance: decimalField(20, 2, 'currentBalance'),
    committedAmount: decimalField(20, 2, 'committedAmount'),
    amortizationMonths: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    ioPeriodMonths: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    annualDebtService: decimalField(20, 2, 'annualDebtService', { defaultValue: '0.00' }),
    minDscrCovenant: decimalField(8, 4, 'minDscrCovenant', { allowNull: true }),
    maxLtvCovenant: decimalField(8, 6, 'maxLtvCovenant', { allowNull: true }),
    status: {
      type: DataTypes.ENUM(...DEBT_STATUSES),
      allowNull: false,
      defaultValue: 'active',
    },
    drawSchedule: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'PropertyDebt',
    tableName: 'PropertyDebts',
    underscored: true,
    indexes: [
      { fields: ['property_id'] },
      { fields: ['fund_id'] },
      { fields: ['status'] },
    ],
  }
);

export default PropertyDebt;
export { PropertyDebt };
