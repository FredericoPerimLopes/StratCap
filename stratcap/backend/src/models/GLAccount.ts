import { Model, DataTypes, Op, Optional } from 'sequelize';
import sequelize from '../db/database';

export interface GLAccountAttributes {
  id: number;
  /** The fund whose books the account belongs to. Null is an account shared by every fund. */
  fundId?: number | null;
  /** Set on the starter accounts that automatic postings use, e.g. `cash`. */
  systemKey?: string | null;
  accountNumber: string;
  accountName: string;
  accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  category: 'current_assets' | 'non_current_assets' | 'current_liabilities' | 'non_current_liabilities' | 'equity' | 'operating_revenue' | 'non_operating_revenue' | 'operating_expenses' | 'non_operating_expenses';
  subCategory?: string;
  parentAccountId?: number;
  isActive: boolean;
  requiresSubAccount: boolean;
  allowsDirectPosting: boolean;
  normalBalance: 'debit' | 'credit';
  description?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface GLAccountCreationAttributes extends Optional<GLAccountAttributes, 'id' | 'createdAt' | 'updatedAt'> {}

export class GLAccount extends Model<GLAccountAttributes, GLAccountCreationAttributes> implements GLAccountAttributes {
  public declare id: number;
  public declare fundId?: number | null;
  public declare systemKey?: string | null;
  public declare accountNumber: string;
  public declare accountName: string;
  public declare accountType: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
  public declare category: 'current_assets' | 'non_current_assets' | 'current_liabilities' | 'non_current_liabilities' | 'equity' | 'operating_revenue' | 'non_operating_revenue' | 'operating_expenses' | 'non_operating_expenses';
  public declare subCategory?: string;
  public declare parentAccountId?: number;
  public declare isActive: boolean;
  public declare requiresSubAccount: boolean;
  public declare allowsDirectPosting: boolean;
  public declare normalBalance: 'debit' | 'credit';
  public declare description?: string;
  public declare metadata?: Record<string, any>;

  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  public declare children?: GLAccount[];
  public declare parent?: GLAccount;

  /**
   * Get the full account path (including parent accounts)
   */
  public getAccountPath(): string {
    if (this.parent) {
      return `${this.parent.getAccountPath()} > ${this.accountName}`;
    }
    return this.accountName;
  }

  /**
   * Check if account can accept direct journal entries
   */
  public canPostDirectly(): boolean {
    return this.isActive && this.allowsDirectPosting && !this.requiresSubAccount;
  }

  /**
   * Get account balance type based on normal balance and account type
   */
  public getBalanceType(amount: number): 'debit' | 'credit' {
    if (amount >= 0) {
      return this.normalBalance;
    }
    return this.normalBalance === 'debit' ? 'credit' : 'debit';
  }
}

GLAccount.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'Funds',
        key: 'id',
      },
    },
    systemKey: {
      type: DataTypes.STRING(40),
      allowNull: true,
    },
    accountNumber: {
      type: DataTypes.STRING(20),
      allowNull: false,
      validate: {
        notEmpty: true,
      },
    },
    accountName: {
      type: DataTypes.STRING(255),
      allowNull: false,
      validate: {
        notEmpty: true,
      },
    },
    accountType: {
      type: DataTypes.ENUM('asset', 'liability', 'equity', 'revenue', 'expense'),
      allowNull: false,
    },
    category: {
      type: DataTypes.ENUM(
        'current_assets',
        'non_current_assets',
        'current_liabilities',
        'non_current_liabilities',
        'equity',
        'operating_revenue',
        'non_operating_revenue',
        'operating_expenses',
        'non_operating_expenses'
      ),
      allowNull: false,
    },
    subCategory: {
      type: DataTypes.STRING(100),
      allowNull: true,
    },
    parentAccountId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'GLAccounts',
        key: 'id',
      },
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    requiresSubAccount: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    allowsDirectPosting: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
    },
    normalBalance: {
      type: DataTypes.ENUM('debit', 'credit'),
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'GLAccounts',
    timestamps: true,
    indexes: [
      // An account number is unique within a fund's books, and among the shared accounts.
      { name: 'gl_accounts_fund_number', fields: ['fund_id', 'account_number'], unique: true, where: { fund_id: { [Op.ne]: null } } },
      { name: 'gl_accounts_shared_number', fields: ['account_number'], unique: true, where: { fund_id: null } },
      { name: 'gl_accounts_fund_system_key', fields: ['fund_id', 'system_key'], unique: true, where: { system_key: { [Op.ne]: null } } },
      {
        fields: ['account_type'],
      },
      {
        fields: ['category'],
      },
      {
        fields: ['parent_account_id'],
      },
      {
        fields: ['is_active'],
      },
    ],
  }
);

// Self-referencing association for parent-child relationships
GLAccount.belongsTo(GLAccount, { as: 'parent', foreignKey: 'parentAccountId' });
GLAccount.hasMany(GLAccount, { as: 'children', foreignKey: 'parentAccountId' });

export default GLAccount;