import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import type { MatchTargetType } from './BankStatementLine';

/**
 * One confirmed application of (part of) a bank line to a target, with what the apply wrote so an
 * unmatch can reverse exactly that and nothing else.
 */
export interface BankLineApplicationAttributes {
  id: number;
  statementLineId: number;
  fundId: number;
  targetType: MatchTargetType;
  targetId: number;
  action: 'payment' | 'settle' | 'return';
  amount: string;
  status: 'active' | 'reversed';
  previousPaidAmount?: string | null;
  cumulativePaidAfter?: string | null;
  previousPaidDate?: Date | null;
  previousStatus?: string | null;
  cashTransactionId?: number | null;
  journalEntryId?: number | null;
  reversalCashTransactionId?: number | null;
  reversalJournalEntryId?: number | null;
  appliedBy?: number | null;
  appliedAt: Date;
  reversedBy?: number | null;
  reversedAt?: Date | null;
  reversalReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  BankLineApplicationAttributes,
  | 'id'
  | 'status'
  | 'previousPaidAmount'
  | 'cumulativePaidAfter'
  | 'previousPaidDate'
  | 'previousStatus'
  | 'cashTransactionId'
  | 'journalEntryId'
  | 'reversalCashTransactionId'
  | 'reversalJournalEntryId'
  | 'appliedBy'
  | 'reversedBy'
  | 'reversedAt'
  | 'reversalReason'
>;

class BankLineApplication
  extends Model<BankLineApplicationAttributes, CreationAttributes>
  implements BankLineApplicationAttributes
{
  public id!: number;
  public statementLineId!: number;
  public fundId!: number;
  public targetType!: MatchTargetType;
  public targetId!: number;
  public action!: 'payment' | 'settle' | 'return';
  public amount!: string;
  public status!: 'active' | 'reversed';
  public previousPaidAmount?: string | null;
  public cumulativePaidAfter?: string | null;
  public previousPaidDate?: Date | null;
  public previousStatus?: string | null;
  public cashTransactionId?: number | null;
  public journalEntryId?: number | null;
  public reversalCashTransactionId?: number | null;
  public reversalJournalEntryId?: number | null;
  public appliedBy?: number | null;
  public appliedAt!: Date;
  public reversedBy?: number | null;
  public reversedAt?: Date | null;
  public reversalReason?: string | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    BankLineApplication.belongsTo(models.BankStatementLine, { foreignKey: 'statementLineId', as: 'line' });
  }
}

const decimalField = (field: 'amount' | 'previousPaidAmount' | 'cumulativePaidAfter', allowNull: boolean) => ({
  type: DataTypes.DECIMAL(20, 2),
  allowNull,
  get(this: BankLineApplication) {
    const v = this.getDataValue(field);
    return v === null || v === undefined ? (allowNull ? null : '0.00') : new Decimal(v as any).toFixed(2);
  },
});

const userRef = () => ({
  type: DataTypes.INTEGER,
  allowNull: true,
  references: { model: 'Users', key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: 'SET NULL',
});

BankLineApplication.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    statementLineId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'BankStatementLines', key: 'id' },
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
    targetType: { type: DataTypes.STRING(32), allowNull: false },
    targetId: { type: DataTypes.INTEGER, allowNull: false },
    action: { type: DataTypes.STRING(16), allowNull: false },
    amount: decimalField('amount', false),
    status: { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'active' },
    previousPaidAmount: decimalField('previousPaidAmount', true),
    cumulativePaidAfter: decimalField('cumulativePaidAfter', true),
    previousPaidDate: { type: DataTypes.DATE, allowNull: true },
    previousStatus: { type: DataTypes.STRING(32), allowNull: true },
    cashTransactionId: { type: DataTypes.INTEGER, allowNull: true },
    journalEntryId: { type: DataTypes.INTEGER, allowNull: true },
    reversalCashTransactionId: { type: DataTypes.INTEGER, allowNull: true },
    reversalJournalEntryId: { type: DataTypes.INTEGER, allowNull: true },
    appliedBy: userRef(),
    appliedAt: { type: DataTypes.DATE, allowNull: false },
    reversedBy: userRef(),
    reversedAt: { type: DataTypes.DATE, allowNull: true },
    reversalReason: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    modelName: 'BankLineApplication',
    tableName: 'BankLineApplications',
    underscored: true,
    indexes: [
      { name: 'bank_line_applications_line_idx', fields: ['statement_line_id'] },
      { name: 'bank_line_applications_target_idx', fields: ['target_type', 'target_id', 'status'] },
    ],
  }
);

export default BankLineApplication;
export { BankLineApplication };
