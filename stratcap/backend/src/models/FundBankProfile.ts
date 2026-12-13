import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * Per-fund originator profile for bank files. Identifiers that let someone debit or impersonate
 * the fund's account (ODFI account, debtor IBAN, company identification) live only in
 * `secretsEncrypted`; the plain columns hold names, BICs and last-4 masks for display.
 */
export interface FundBankProfileSecrets {
  companyIdentification?: string | null;
  immediateOrigin?: string | null;
  odfiRoutingNumber?: string | null;
  odfiAccountNumber?: string | null;
  debtorIban?: string | null;
  debtorAccountNumber?: string | null;
}

export interface FundBankProfileMasks {
  companyIdentification?: string | null;
  immediateOrigin?: string | null;
  odfiRoutingNumber?: string | null;
  odfiAccountNumber?: string | null;
  debtorIban?: string | null;
  debtorAccountNumber?: string | null;
}

export interface FundBankProfileAttributes {
  id: number;
  fundId: number;
  companyName: string;
  originatorName: string;
  odfiBankName?: string | null;
  companyEntryDescription: string;
  nachaOffsetEntry: boolean;
  debtorName?: string | null;
  debtorBic?: string | null;
  debtorCountry?: string | null;
  secretsEncrypted: string;
  masks: FundBankProfileMasks;
  updatedBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type FundBankProfileCreationAttributes = Optional<
  FundBankProfileAttributes,
  'id' | 'odfiBankName' | 'companyEntryDescription' | 'nachaOffsetEntry' | 'debtorName' | 'debtorBic' | 'debtorCountry' | 'masks' | 'updatedBy' | 'createdAt' | 'updatedAt'
>;

class FundBankProfile
  extends Model<FundBankProfileAttributes, FundBankProfileCreationAttributes>
  implements FundBankProfileAttributes {
  public id!: number;
  public fundId!: number;
  public companyName!: string;
  public originatorName!: string;
  public odfiBankName?: string | null;
  public companyEntryDescription!: string;
  public nachaOffsetEntry!: boolean;
  public debtorName?: string | null;
  public debtorBic?: string | null;
  public debtorCountry?: string | null;
  public secretsEncrypted!: string;
  public masks!: FundBankProfileMasks;
  public updatedBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public toJSON(): Record<string, unknown> {
    const json = { ...(super.toJSON() as unknown as Record<string, unknown>) };
    delete json.secretsEncrypted;
    return json;
  }

  public static associate(models: any) {
    FundBankProfile.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
  }
}

FundBankProfile.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      unique: true,
      references: { model: 'Funds', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    companyName: { type: DataTypes.STRING(16), allowNull: false },
    originatorName: { type: DataTypes.STRING(70), allowNull: false },
    odfiBankName: { type: DataTypes.STRING(23), allowNull: true },
    companyEntryDescription: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'DISTRIB' },
    nachaOffsetEntry: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    debtorName: { type: DataTypes.STRING(70), allowNull: true },
    debtorBic: { type: DataTypes.STRING(11), allowNull: true },
    debtorCountry: { type: DataTypes.CHAR(2), allowNull: true },
    secretsEncrypted: { type: DataTypes.TEXT, allowNull: false },
    masks: { type: DataTypes.JSONB, allowNull: false, defaultValue: {} },
    updatedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
  },
  {
    sequelize,
    modelName: 'FundBankProfile',
    tableName: 'FundBankProfiles',
    underscored: true,
  },
);

export default FundBankProfile;
