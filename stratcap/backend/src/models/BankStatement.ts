import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';

export const STATEMENT_FORMATS = ['csv', 'camt053'] as const;
export type StatementFormat = typeof STATEMENT_FORMATS[number];
export const BALANCE_STATUSES = ['ok', 'break', 'not_provided'] as const;
export type BalanceStatus = typeof BALANCE_STATUSES[number];

export interface BankStatementAttributes {
  id: number;
  fundId: number;
  bankAccountMappingId: number;
  format: StatementFormat;
  statementIdentifier: string;
  fileHash: string;
  fileName: string;
  storageDriver?: string | null;
  storageKey?: string | null;
  currency: string;
  fromDate?: string | null;
  toDate?: string | null;
  openingBalance?: string | null;
  closingBalance?: string | null;
  computedClosingBalance?: string | null;
  balanceStatus: BalanceStatus;
  balanceDifference?: string | null;
  lineCount: number;
  duplicateLineCount: number;
  importedBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  BankStatementAttributes,
  | 'id'
  | 'storageDriver'
  | 'storageKey'
  | 'fromDate'
  | 'toDate'
  | 'openingBalance'
  | 'closingBalance'
  | 'computedClosingBalance'
  | 'balanceStatus'
  | 'balanceDifference'
  | 'lineCount'
  | 'duplicateLineCount'
  | 'importedBy'
>;

class BankStatement extends Model<BankStatementAttributes, CreationAttributes> implements BankStatementAttributes {
  public id!: number;
  public fundId!: number;
  public bankAccountMappingId!: number;
  public format!: StatementFormat;
  public statementIdentifier!: string;
  public fileHash!: string;
  public fileName!: string;
  public storageDriver?: string | null;
  public storageKey?: string | null;
  public currency!: string;
  public fromDate?: string | null;
  public toDate?: string | null;
  public openingBalance?: string | null;
  public closingBalance?: string | null;
  public computedClosingBalance?: string | null;
  public balanceStatus!: BalanceStatus;
  public balanceDifference?: string | null;
  public lineCount!: number;
  public duplicateLineCount!: number;
  public importedBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    BankStatement.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    BankStatement.belongsTo(models.BankStatementMapping, { foreignKey: 'bankAccountMappingId', as: 'bankAccount' });
    BankStatement.hasMany(models.BankStatementLine, { foreignKey: 'statementId', as: 'lines' });
  }
}

const optionalMoney = (field: keyof BankStatementAttributes) => ({
  type: DataTypes.DECIMAL(20, 2),
  allowNull: true,
  get(this: BankStatement) {
    const v = this.getDataValue(field);
    return v === null || v === undefined ? null : new Decimal(v as any).toFixed(2);
  },
});

BankStatement.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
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
    format: { type: DataTypes.STRING(16), allowNull: false },
    statementIdentifier: { type: DataTypes.STRING(140), allowNull: false },
    fileHash: { type: DataTypes.STRING(64), allowNull: false },
    fileName: { type: DataTypes.STRING(255), allowNull: false },
    storageDriver: { type: DataTypes.STRING(16), allowNull: true },
    storageKey: { type: DataTypes.STRING(512), allowNull: true },
    currency: { type: DataTypes.STRING(3), allowNull: false },
    fromDate: { type: DataTypes.DATEONLY, allowNull: true },
    toDate: { type: DataTypes.DATEONLY, allowNull: true },
    openingBalance: optionalMoney('openingBalance'),
    closingBalance: optionalMoney('closingBalance'),
    computedClosingBalance: optionalMoney('computedClosingBalance'),
    balanceStatus: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'not_provided' },
    balanceDifference: optionalMoney('balanceDifference'),
    lineCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    duplicateLineCount: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    importedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
  },
  {
    sequelize,
    modelName: 'BankStatement',
    tableName: 'BankStatements',
    underscored: true,
    indexes: [
      // One row per statement inside a file; the same file for the same account imports once.
      {
        name: 'bank_statements_account_file_stmt_uidx',
        unique: true,
        fields: ['bank_account_mapping_id', 'file_hash', 'statement_identifier'],
      },
      { name: 'bank_statements_fund_idx', fields: ['fund_id'] },
    ],
  }
);

export default BankStatement;
export { BankStatement };
