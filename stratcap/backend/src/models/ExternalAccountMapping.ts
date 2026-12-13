import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * StratCap GL account -> account in an external book of record, per fund and target system.
 * (GLAccountMapping is a different thing: it routes subledger events to StratCap GL accounts.)
 */
export const ACCOUNTING_TARGETS = ['quickbooks_online', 'xero', 'netsuite'] as const;
export type AccountingTarget = typeof ACCOUNTING_TARGETS[number];

export interface ExternalAccountMappingAttributes {
  id: number;
  fundId: number;
  target: AccountingTarget;
  glAccountId: number;
  externalAccountCode?: string | null;
  externalAccountName?: string | null;
  /** Xero needs a tax rate name on every manual journal line (e.g. "Tax Exempt", "BAS Excluded"). */
  taxCode?: string | null;
  updatedBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<
  ExternalAccountMappingAttributes,
  'id' | 'externalAccountCode' | 'externalAccountName' | 'taxCode' | 'updatedBy'
>;

class ExternalAccountMapping
  extends Model<ExternalAccountMappingAttributes, CreationAttributes>
  implements ExternalAccountMappingAttributes
{
  public id!: number;
  public fundId!: number;
  public target!: AccountingTarget;
  public glAccountId!: number;
  public externalAccountCode?: string | null;
  public externalAccountName?: string | null;
  public taxCode?: string | null;
  public updatedBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    ExternalAccountMapping.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    ExternalAccountMapping.belongsTo(models.GLAccount, { foreignKey: 'glAccountId', as: 'glAccount' });
  }
}

ExternalAccountMapping.init(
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
    glAccountId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'GLAccounts', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    externalAccountCode: { type: DataTypes.STRING(100), allowNull: true },
    externalAccountName: { type: DataTypes.STRING(255), allowNull: true },
    taxCode: { type: DataTypes.STRING(100), allowNull: true },
    updatedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
  },
  {
    sequelize,
    modelName: 'ExternalAccountMapping',
    tableName: 'ExternalAccountMappings',
    underscored: true,
    indexes: [
      { name: 'external_account_mappings_fund_target_gl_uidx', unique: true, fields: ['fund_id', 'target', 'gl_account_id'] },
    ],
  }
);

export default ExternalAccountMapping;
export { ExternalAccountMapping };
