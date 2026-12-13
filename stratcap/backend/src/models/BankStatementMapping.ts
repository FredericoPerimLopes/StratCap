import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * A fund bank account as reconciliation sees it, with the saved CSV column mapping used to read
 * that bank's statement exports. The account number itself is never stored: only its last four
 * characters (for display) and a keyed hash (to recognise the account inside a camt.053 file).
 */
export interface CsvColumnMapping {
  delimiter?: string;
  hasHeader?: boolean;
  skipRows?: number;
  dateFormat?: string;
  decimalSeparator?: '.' | ',';
  /** How a single signed amount column reads: credit_positive = money in is positive. */
  amountSign?: 'credit_positive' | 'debit_positive';
  defaultCurrency?: string;
  /** Header name or zero-based column index per field. */
  columns: {
    bookingDate: string | number;
    valueDate?: string | number;
    amount?: string | number;
    debit?: string | number;
    credit?: string | number;
    creditDebitIndicator?: string | number;
    currency?: string | number;
    reference?: string | number;
    description?: string | number;
    counterparty?: string | number;
    endToEndId?: string | number;
    bankReference?: string | number;
  };
}

export interface BankStatementMappingAttributes {
  id: number;
  fundId: number;
  name: string;
  currency: string;
  bankName?: string | null;
  accountLast4?: string | null;
  accountHash?: string | null;
  csvMapping?: CsvColumnMapping | null;
  isActive: boolean;
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  BankStatementMappingAttributes,
  'id' | 'bankName' | 'accountLast4' | 'accountHash' | 'csvMapping' | 'isActive' | 'createdBy'
>;

class BankStatementMapping
  extends Model<BankStatementMappingAttributes, CreationAttributes>
  implements BankStatementMappingAttributes
{
  public id!: number;
  public fundId!: number;
  public name!: string;
  public currency!: string;
  public bankName?: string | null;
  public accountLast4?: string | null;
  public accountHash?: string | null;
  public csvMapping?: CsvColumnMapping | null;
  public isActive!: boolean;
  public createdBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    BankStatementMapping.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
  }

  public toJSON(): object {
    const values: Record<string, unknown> = { ...(this.get() as any) };
    delete values.accountHash;
    return values;
  }
}

BankStatementMapping.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    name: { type: DataTypes.STRING(120), allowNull: false },
    currency: { type: DataTypes.STRING(3), allowNull: false },
    bankName: { type: DataTypes.STRING(120), allowNull: true },
    accountLast4: { type: DataTypes.STRING(4), allowNull: true },
    accountHash: { type: DataTypes.STRING(128), allowNull: true },
    csvMapping: { type: DataTypes.JSONB, allowNull: true },
    isActive: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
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
    modelName: 'BankStatementMapping',
    tableName: 'BankStatementMappings',
    underscored: true,
    indexes: [{ name: 'bank_statement_mappings_fund_name_uidx', unique: true, fields: ['fund_id', 'name'] }],
  }
);

export default BankStatementMapping;
export { BankStatementMapping };
