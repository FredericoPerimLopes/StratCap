import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';

export const MATCH_STATUSES = ['unmatched', 'suggested', 'matched', 'ignored'] as const;
export type MatchStatus = typeof MATCH_STATUSES[number];
export const MATCH_TARGET_TYPES = ['capital_allocation', 'payment_instruction'] as const;
export type MatchTargetType = typeof MATCH_TARGET_TYPES[number];

export interface MatchTargetRef {
  targetType: MatchTargetType;
  targetId: number;
  /** Amount of this bank line applied to the target (2dp string). */
  amount: string;
  /** For payment instructions: settle an outbound payment or record its return. */
  action?: 'settle' | 'return';
  label?: string;
}

export interface MatchSuggestion {
  targets: MatchTargetRef[];
  confidence: number;
  reasons: string[];
  autoConfirmable?: boolean;
}

export interface BankStatementLineAttributes {
  id: number;
  statementId: number;
  bankAccountMappingId: number;
  fundId: number;
  lineFingerprint: string;
  sequence: number;
  bookingDate: string;
  valueDate?: string | null;
  /** Always positive; `direction` says which way the money moved. */
  amount: string;
  direction: 'credit' | 'debit';
  currency: string;
  endToEndId?: string | null;
  bankReference?: string | null;
  reference?: string | null;
  remittanceInfo?: string | null;
  counterpartyName?: string | null;
  counterpartyAccountLast4?: string | null;
  isReversal: boolean;
  matchStatus: MatchStatus;
  matchedTargetType?: MatchTargetType | null;
  matchedTargetId?: number | null;
  matchedAmount: string;
  matchConfidence?: number | null;
  matchReasons?: string[] | null;
  suggestions?: MatchSuggestion[] | null;
  ignoredReason?: string | null;
  matchedBy?: number | null;
  matchedAt?: Date | null;
  rawData?: Record<string, unknown> | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  BankStatementLineAttributes,
  | 'id'
  | 'valueDate'
  | 'endToEndId'
  | 'bankReference'
  | 'reference'
  | 'remittanceInfo'
  | 'counterpartyName'
  | 'counterpartyAccountLast4'
  | 'isReversal'
  | 'matchStatus'
  | 'matchedTargetType'
  | 'matchedTargetId'
  | 'matchedAmount'
  | 'matchConfidence'
  | 'matchReasons'
  | 'suggestions'
  | 'ignoredReason'
  | 'matchedBy'
  | 'matchedAt'
  | 'rawData'
>;

class BankStatementLine
  extends Model<BankStatementLineAttributes, CreationAttributes>
  implements BankStatementLineAttributes
{
  public id!: number;
  public statementId!: number;
  public bankAccountMappingId!: number;
  public fundId!: number;
  public lineFingerprint!: string;
  public sequence!: number;
  public bookingDate!: string;
  public valueDate?: string | null;
  public amount!: string;
  public direction!: 'credit' | 'debit';
  public currency!: string;
  public endToEndId?: string | null;
  public bankReference?: string | null;
  public reference?: string | null;
  public remittanceInfo?: string | null;
  public counterpartyName?: string | null;
  public counterpartyAccountLast4?: string | null;
  public isReversal!: boolean;
  public matchStatus!: MatchStatus;
  public matchedTargetType?: MatchTargetType | null;
  public matchedTargetId?: number | null;
  public matchedAmount!: string;
  public matchConfidence?: number | null;
  public matchReasons?: string[] | null;
  public suggestions?: MatchSuggestion[] | null;
  public ignoredReason?: string | null;
  public matchedBy?: number | null;
  public matchedAt?: Date | null;
  public rawData?: Record<string, unknown> | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    BankStatementLine.belongsTo(models.BankStatement, { foreignKey: 'statementId', as: 'statement' });
    BankStatementLine.belongsTo(models.BankStatementMapping, { foreignKey: 'bankAccountMappingId', as: 'bankAccount' });
    BankStatementLine.hasMany(models.BankLineApplication, { foreignKey: 'statementLineId', as: 'applications' });
  }
}

const money = (field: 'amount' | 'matchedAmount') => ({
  type: DataTypes.DECIMAL(20, 2),
  allowNull: false,
  defaultValue: '0.00',
  get(this: BankStatementLine) {
    return new Decimal((this.getDataValue(field) as any) ?? 0).toFixed(2);
  },
});

BankStatementLine.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    statementId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'BankStatements', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    bankAccountMappingId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'BankStatementMappings', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    lineFingerprint: { type: DataTypes.STRING(64), allowNull: false },
    sequence: { type: DataTypes.INTEGER, allowNull: false },
    bookingDate: { type: DataTypes.DATEONLY, allowNull: false },
    valueDate: { type: DataTypes.DATEONLY, allowNull: true },
    amount: money('amount'),
    direction: { type: DataTypes.STRING(6), allowNull: false },
    currency: { type: DataTypes.STRING(3), allowNull: false },
    endToEndId: { type: DataTypes.STRING(35), allowNull: true },
    bankReference: { type: DataTypes.STRING(140), allowNull: true },
    reference: { type: DataTypes.STRING(140), allowNull: true },
    remittanceInfo: { type: DataTypes.TEXT, allowNull: true },
    counterpartyName: { type: DataTypes.STRING(140), allowNull: true },
    counterpartyAccountLast4: { type: DataTypes.STRING(4), allowNull: true },
    isReversal: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    matchStatus: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'unmatched' },
    matchedTargetType: { type: DataTypes.STRING(32), allowNull: true },
    matchedTargetId: { type: DataTypes.INTEGER, allowNull: true },
    matchedAmount: money('matchedAmount'),
    matchConfidence: { type: DataTypes.INTEGER, allowNull: true },
    matchReasons: { type: DataTypes.JSONB, allowNull: true },
    suggestions: { type: DataTypes.JSONB, allowNull: true },
    ignoredReason: { type: DataTypes.TEXT, allowNull: true },
    matchedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
    matchedAt: { type: DataTypes.DATE, allowNull: true },
    rawData: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    sequelize,
    modelName: 'BankStatementLine',
    tableName: 'BankStatementLines',
    underscored: true,
    indexes: [
      // Per-line idempotency: the same bank transaction seen in an overlapping statement is skipped.
      { name: 'bank_statement_lines_account_fingerprint_uidx', unique: true, fields: ['bank_account_mapping_id', 'line_fingerprint'] },
      { name: 'bank_statement_lines_statement_idx', fields: ['statement_id'] },
      { name: 'bank_statement_lines_fund_status_idx', fields: ['fund_id', 'match_status'] },
      { name: 'bank_statement_lines_end_to_end_idx', fields: ['end_to_end_id'] },
    ],
  }
);

export default BankStatementLine;
export { BankStatementLine };
