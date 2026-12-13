import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';

export const FX_REVALUATION_STATUSES = ['posted', 'reversed'] as const;
export type FXRevaluationStatus = typeof FX_REVALUATION_STATUSES[number];

export interface FXRevaluationRunAttributes {
  id: number;
  fundId: number;
  periodEndDate: string;
  functionalCurrency: string;
  status: FXRevaluationStatus;
  journalEntryId?: number | null;
  reversalJournalEntryId?: number | null;
  autoReverse: boolean;
  reversalDate?: string | null;
  totalGain: string;
  totalLoss: string;
  netGainLoss: string;
  maxRateAgeDays: number;
  lines: Record<string, any>[];
  postedBy?: number | null;
  postedAt?: Date | null;
  reversedBy?: number | null;
  reversedAt?: Date | null;
  reversalReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type FXRevaluationRunCreationAttributes = Optional<
  FXRevaluationRunAttributes,
  | 'id'
  | 'status'
  | 'journalEntryId'
  | 'reversalJournalEntryId'
  | 'autoReverse'
  | 'reversalDate'
  | 'totalGain'
  | 'totalLoss'
  | 'netGainLoss'
  | 'lines'
  | 'postedBy'
  | 'postedAt'
  | 'reversedBy'
  | 'reversedAt'
  | 'reversalReason'
>;

class FXRevaluationRun
  extends Model<FXRevaluationRunAttributes, FXRevaluationRunCreationAttributes>
  implements FXRevaluationRunAttributes
{
  public id!: number;
  public fundId!: number;
  public periodEndDate!: string;
  public functionalCurrency!: string;
  public status!: FXRevaluationStatus;
  public journalEntryId?: number | null;
  public reversalJournalEntryId?: number | null;
  public autoReverse!: boolean;
  public reversalDate?: string | null;
  public totalGain!: string;
  public totalLoss!: string;
  public netGainLoss!: string;
  public maxRateAgeDays!: number;
  public lines!: Record<string, any>[];
  public postedBy?: number | null;
  public postedAt?: Date | null;
  public reversedBy?: number | null;
  public reversedAt?: Date | null;
  public reversalReason?: string | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    FXRevaluationRun.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    FXRevaluationRun.belongsTo(models.JournalEntry, { foreignKey: 'journalEntryId', as: 'journalEntry' });
    FXRevaluationRun.belongsTo(models.JournalEntry, { foreignKey: 'reversalJournalEntryId', as: 'reversalJournalEntry' });
    FXRevaluationRun.belongsTo(models.User, { foreignKey: 'postedBy', as: 'poster' });
  }
}

const money = (field: 'totalGain' | 'totalLoss' | 'netGainLoss') => ({
  type: DataTypes.DECIMAL(20, 2),
  allowNull: false,
  defaultValue: '0.00',
  get(this: FXRevaluationRun) {
    return new Decimal(this.getDataValue(field) ?? 0).toFixed(2);
  },
});

const userRef = () => ({
  type: DataTypes.INTEGER,
  allowNull: true,
  references: { model: 'Users', key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: 'SET NULL',
});

const journalRef = () => ({
  type: DataTypes.INTEGER,
  allowNull: true,
  references: { model: 'JournalEntries', key: 'id' },
  onUpdate: 'CASCADE',
  onDelete: 'SET NULL',
});

FXRevaluationRun.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    periodEndDate: { type: DataTypes.DATEONLY, allowNull: false },
    functionalCurrency: { type: DataTypes.STRING(3), allowNull: false },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'posted' },
    journalEntryId: journalRef(),
    reversalJournalEntryId: journalRef(),
    autoReverse: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    reversalDate: { type: DataTypes.DATEONLY, allowNull: true },
    totalGain: money('totalGain'),
    totalLoss: money('totalLoss'),
    netGainLoss: money('netGainLoss'),
    maxRateAgeDays: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 5 },
    lines: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    postedBy: userRef(),
    postedAt: { type: DataTypes.DATE, allowNull: true },
    reversedBy: userRef(),
    reversedAt: { type: DataTypes.DATE, allowNull: true },
    reversalReason: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    modelName: 'FXRevaluationRun',
    tableName: 'FXRevaluationRuns',
    underscored: true,
    indexes: [
      // At most one live (posted) revaluation per fund and period end; reversed runs do not block a re-run.
      {
        name: 'fx_revaluation_runs_fund_period_posted_uidx',
        unique: true,
        fields: ['fund_id', 'period_end_date'],
        where: { status: 'posted' },
      },
      { name: 'fx_revaluation_runs_fund_period_idx', fields: ['fund_id', 'period_end_date'] },
    ],
  }
);

export default FXRevaluationRun;
export { FXRevaluationRun };
