import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';
import type { AccountingTarget } from './ExternalAccountMapping';

export interface AccountingExportRunAttributes {
  id: number;
  fundId: number;
  target: AccountingTarget;
  periodStart: string;
  periodEnd: string;
  entryCount: number;
  lineCount: number;
  /** Sums of the exported (2dp, as written to the file) debit and credit columns. */
  totalDebit: string;
  totalCredit: string;
  fileName: string;
  fileHash: string;
  storageDriver: string;
  storageKey: string;
  isReexport: boolean;
  reexportReason?: string | null;
  options?: Record<string, unknown> | null;
  warnings?: string[] | null;
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  AccountingExportRunAttributes,
  'id' | 'isReexport' | 'reexportReason' | 'options' | 'warnings' | 'createdBy'
>;

class AccountingExportRun
  extends Model<AccountingExportRunAttributes, CreationAttributes>
  implements AccountingExportRunAttributes
{
  public id!: number;
  public fundId!: number;
  public target!: AccountingTarget;
  public periodStart!: string;
  public periodEnd!: string;
  public entryCount!: number;
  public lineCount!: number;
  public totalDebit!: string;
  public totalCredit!: string;
  public fileName!: string;
  public fileHash!: string;
  public storageDriver!: string;
  public storageKey!: string;
  public isReexport!: boolean;
  public reexportReason?: string | null;
  public options?: Record<string, unknown> | null;
  public warnings?: string[] | null;
  public createdBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    AccountingExportRun.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    AccountingExportRun.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator' });
    AccountingExportRun.hasMany(models.AccountingExportRunEntry, { foreignKey: 'runId', as: 'entries' });
  }
}

const money = (field: 'totalDebit' | 'totalCredit') => ({
  type: DataTypes.DECIMAL(20, 2),
  allowNull: false,
  defaultValue: '0.00',
  get(this: AccountingExportRun) {
    return new Decimal((this.getDataValue(field) as any) ?? 0).toFixed(2);
  },
});

AccountingExportRun.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    target: { type: DataTypes.STRING(32), allowNull: false },
    periodStart: { type: DataTypes.DATEONLY, allowNull: false },
    periodEnd: { type: DataTypes.DATEONLY, allowNull: false },
    entryCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    lineCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    totalDebit: money('totalDebit'),
    totalCredit: money('totalCredit'),
    fileName: { type: DataTypes.STRING(255), allowNull: false },
    fileHash: { type: DataTypes.STRING(64), allowNull: false },
    storageDriver: { type: DataTypes.STRING(16), allowNull: false },
    storageKey: { type: DataTypes.STRING(512), allowNull: false },
    isReexport: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    reexportReason: { type: DataTypes.TEXT, allowNull: true },
    options: { type: DataTypes.JSONB, allowNull: true },
    warnings: { type: DataTypes.JSONB, allowNull: true },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
  },
  {
    sequelize,
    modelName: 'AccountingExportRun',
    tableName: 'AccountingExportRuns',
    underscored: true,
    indexes: [{ name: 'accounting_export_runs_fund_target_idx', fields: ['fund_id', 'target'] }],
  }
);

export interface AccountingExportRunEntryAttributes {
  id: number;
  runId: number;
  fundId: number;
  target: AccountingTarget;
  journalEntryId: number;
  isReexport: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Which journal entries a run carried; the partial unique index makes "exported once per target" hold under concurrency. */
class AccountingExportRunEntry
  extends Model<AccountingExportRunEntryAttributes, Optional<AccountingExportRunEntryAttributes, 'id' | 'isReexport'>>
  implements AccountingExportRunEntryAttributes
{
  public id!: number;
  public runId!: number;
  public fundId!: number;
  public target!: AccountingTarget;
  public journalEntryId!: number;
  public isReexport!: boolean;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    AccountingExportRunEntry.belongsTo(models.AccountingExportRun, { foreignKey: 'runId', as: 'run' });
  }
}

AccountingExportRunEntry.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    runId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'AccountingExportRuns', key: 'id' },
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
    target: { type: DataTypes.STRING(32), allowNull: false },
    journalEntryId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'JournalEntries', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    isReexport: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  },
  {
    sequelize,
    modelName: 'AccountingExportRunEntry',
    tableName: 'AccountingExportRunEntries',
    underscored: true,
    indexes: [
      {
        name: 'accounting_export_run_entries_target_je_uidx',
        unique: true,
        fields: ['target', 'journal_entry_id'],
        where: { is_reexport: false },
      },
      { name: 'accounting_export_run_entries_run_idx', fields: ['run_id'] },
    ],
  }
);

export default AccountingExportRun;
export { AccountingExportRun, AccountingExportRunEntry };
