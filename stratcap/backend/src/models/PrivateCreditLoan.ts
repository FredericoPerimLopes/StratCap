import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';

export const FACILITY_TYPES = [
  'senior_secured',
  'unitranche',
  'mezzanine',
  'first_lien',
  'second_lien',
  'revolver',
] as const;
export type CreditFacilityType = typeof FACILITY_TYPES[number];

export const RATE_TYPES = ['floating', 'fixed'] as const;
export type CreditRateType = typeof RATE_TYPES[number];

export const DAY_COUNT_CONVENTIONS = ['ACT/360', 'ACT/365', '30/360'] as const;
export type DayCountConvention = typeof DAY_COUNT_CONVENTIONS[number];

export const PAYMENT_FREQUENCIES = ['monthly', 'quarterly', 'semi_annual', 'annual'] as const;
export type PaymentFrequency = typeof PAYMENT_FREQUENCIES[number];

export const LOAN_STATUSES = ['active', 'watch', 'default', 'repaid', 'written_off'] as const;
export type CreditLoanStatus = typeof LOAN_STATUSES[number];

export interface PrivateCreditCovenants {
  minDscr?: number;
  actualDscr?: number;
  maxLeverage?: number;
  actualLeverage?: number;
  minInterestCoverage?: number;
  actualInterestCoverage?: number;
  maxLtv?: number;
}

export interface PrivateCreditLoanAttributes {
  id: number;
  fundId: number;
  loanCode: string;
  borrowerName: string;
  facilityType: CreditFacilityType;
  currency: string;
  commitmentAmount: string;
  fundedPrincipal: string;
  pikAccrued: string;
  rateType: CreditRateType;
  baseRate: string;
  spread: string;
  pikRate: string;
  floorRate: string;
  dayCountConvention: DayCountConvention;
  originationDate: string;
  maturityDate: string;
  paymentFrequency: PaymentFrequency;
  ltvRatio?: string | null;
  covenants?: PrivateCreditCovenants | null;
  status: CreditLoanStatus;
  lastAccrualDate?: string | null;
  notes?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type PrivateCreditLoanCreationAttributes = Optional<
  PrivateCreditLoanAttributes,
  | 'id'
  | 'facilityType'
  | 'currency'
  | 'fundedPrincipal'
  | 'pikAccrued'
  | 'rateType'
  | 'baseRate'
  | 'spread'
  | 'pikRate'
  | 'floorRate'
  | 'dayCountConvention'
  | 'paymentFrequency'
  | 'ltvRatio'
  | 'covenants'
  | 'status'
  | 'lastAccrualDate'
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

class PrivateCreditLoan
  extends Model<PrivateCreditLoanAttributes, PrivateCreditLoanCreationAttributes>
  implements PrivateCreditLoanAttributes {
  public id!: number;
  public fundId!: number;
  public loanCode!: string;
  public borrowerName!: string;
  public facilityType!: CreditFacilityType;
  public currency!: string;
  public commitmentAmount!: string;
  public fundedPrincipal!: string;
  public pikAccrued!: string;
  public rateType!: CreditRateType;
  public baseRate!: string;
  public spread!: string;
  public pikRate!: string;
  public floorRate!: string;
  public dayCountConvention!: DayCountConvention;
  public originationDate!: string;
  public maturityDate!: string;
  public paymentFrequency!: PaymentFrequency;
  public ltvRatio?: string | null;
  public covenants?: PrivateCreditCovenants | null;
  public status!: CreditLoanStatus;
  public lastAccrualDate?: string | null;
  public notes?: string | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    PrivateCreditLoan.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
  }
}

PrivateCreditLoan.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    loanCode: { type: DataTypes.STRING(50), allowNull: false },
    borrowerName: { type: DataTypes.STRING(255), allowNull: false },
    facilityType: { type: DataTypes.STRING(40), allowNull: false, defaultValue: 'senior_secured' },
    currency: {
      type: DataTypes.STRING(3),
      allowNull: false,
      defaultValue: 'USD',
      set(val: string) {
        this.setDataValue('currency', String(val || 'USD').trim().toUpperCase());
      },
    },
    commitmentAmount: decField(20, 2, 'commitmentAmount'),
    fundedPrincipal: decField(20, 2, 'fundedPrincipal', { defaultValue: '0.00' }),
    pikAccrued: decField(20, 2, 'pikAccrued', { defaultValue: '0.00' }),
    rateType: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'floating' },
    baseRate: decField(7, 4, 'baseRate', { defaultValue: '0.0000' }),
    spread: decField(7, 4, 'spread', { defaultValue: '0.0000' }),
    pikRate: decField(7, 4, 'pikRate', { defaultValue: '0.0000' }),
    floorRate: decField(7, 4, 'floorRate', { defaultValue: '0.0000' }),
    dayCountConvention: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'ACT/360' },
    originationDate: { type: DataTypes.DATEONLY, allowNull: false },
    maturityDate: { type: DataTypes.DATEONLY, allowNull: false },
    paymentFrequency: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'quarterly' },
    ltvRatio: decField(7, 4, 'ltvRatio', { allowNull: true }),
    covenants: { type: DataTypes.JSONB, allowNull: true },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'active' },
    lastAccrualDate: { type: DataTypes.DATEONLY, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    modelName: 'PrivateCreditLoan',
    tableName: 'PrivateCreditLoans',
    underscored: true,
    indexes: [
      { unique: true, fields: ['fund_id', 'loan_code'] },
      { fields: ['fund_id', 'status'] },
    ],
  }
);

export default PrivateCreditLoan;
export { PrivateCreditLoan };
