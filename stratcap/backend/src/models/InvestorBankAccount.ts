import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const PAYMENT_RAILS = ['ach', 'wire', 'sepa', 'swift'] as const;
export type PaymentRail = typeof PAYMENT_RAILS[number];

export const BANK_ACCOUNT_STATUSES = ['pending_verification', 'active', 'superseded', 'rejected'] as const;
export type BankAccountStatus = typeof BANK_ACCOUNT_STATUSES[number];

export const ACH_ACCOUNT_TYPES = ['checking', 'savings'] as const;
export type AchAccountType = typeof ACH_ACCOUNT_TYPES[number];

export interface BankAccountVerification {
  wireChangeRequestId?: number;
  callbackRecordedBy?: number;
  callbackAt?: string;
  callbackContactName?: string;
  callbackPhoneMasked?: string;
  approvalRequestId?: number | null;
  approverIds?: number[];
  requestedBy?: number;
}

export interface InvestorBankAccountAttributes {
  id: number;
  investorEntityId: number;
  currency: string;
  accountHolderName: string;
  bankName: string;
  bankCountry: string;
  /** AES-256-GCM (FieldEncryption) JSON of { accountNumber, routingNumber, iban }. */
  detailsEncrypted: string;
  accountLast4?: string | null;
  routingLast4?: string | null;
  ibanLast4?: string | null;
  swiftBic?: string | null;
  accountType?: AchAccountType | null;
  intermediaryBankName?: string | null;
  intermediaryBic?: string | null;
  paymentRail: PaymentRail;
  status: BankAccountStatus;
  effectiveFrom?: Date | null;
  activatedAt?: Date | null;
  supersededAt?: Date | null;
  supersededById?: number | null;
  verification?: BankAccountVerification | null;
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type InvestorBankAccountCreationAttributes = Optional<
  InvestorBankAccountAttributes,
  | 'id'
  | 'accountLast4'
  | 'routingLast4'
  | 'ibanLast4'
  | 'swiftBic'
  | 'accountType'
  | 'intermediaryBankName'
  | 'intermediaryBic'
  | 'status'
  | 'effectiveFrom'
  | 'activatedAt'
  | 'supersededAt'
  | 'supersededById'
  | 'verification'
  | 'createdBy'
  | 'createdAt'
  | 'updatedAt'
>;

/**
 * Rows are immutable once written: a change of instructions is a new row that supersedes the old
 * one, so a payment instruction pointing at a row id always means the same bank details.
 */
class InvestorBankAccount
  extends Model<InvestorBankAccountAttributes, InvestorBankAccountCreationAttributes>
  implements InvestorBankAccountAttributes {
  public id!: number;
  public investorEntityId!: number;
  public currency!: string;
  public accountHolderName!: string;
  public bankName!: string;
  public bankCountry!: string;
  public detailsEncrypted!: string;
  public accountLast4?: string | null;
  public routingLast4?: string | null;
  public ibanLast4?: string | null;
  public swiftBic?: string | null;
  public accountType?: AchAccountType | null;
  public intermediaryBankName?: string | null;
  public intermediaryBic?: string | null;
  public paymentRail!: PaymentRail;
  public status!: BankAccountStatus;
  public effectiveFrom?: Date | null;
  public activatedAt?: Date | null;
  public supersededAt?: Date | null;
  public supersededById?: number | null;
  public verification?: BankAccountVerification | null;
  public createdBy?: number | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  /** Ciphertext never leaves the server, even by accident (res.json(row)). */
  public toJSON(): Record<string, unknown> {
    const json = { ...(super.toJSON() as unknown as Record<string, unknown>) };
    delete json.detailsEncrypted;
    return json;
  }

  public static associate(models: any) {
    InvestorBankAccount.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
  }
}

InvestorBankAccount.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorEntities', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    currency: { type: DataTypes.CHAR(3), allowNull: false },
    accountHolderName: { type: DataTypes.STRING(140), allowNull: false },
    bankName: { type: DataTypes.STRING(140), allowNull: false },
    bankCountry: { type: DataTypes.CHAR(2), allowNull: false },
    detailsEncrypted: { type: DataTypes.TEXT, allowNull: false },
    accountLast4: { type: DataTypes.STRING(4), allowNull: true },
    routingLast4: { type: DataTypes.STRING(4), allowNull: true },
    ibanLast4: { type: DataTypes.STRING(4), allowNull: true },
    swiftBic: { type: DataTypes.STRING(11), allowNull: true },
    accountType: { type: DataTypes.ENUM(...ACH_ACCOUNT_TYPES), allowNull: true },
    intermediaryBankName: { type: DataTypes.STRING(140), allowNull: true },
    intermediaryBic: { type: DataTypes.STRING(11), allowNull: true },
    paymentRail: { type: DataTypes.ENUM(...PAYMENT_RAILS), allowNull: false },
    status: { type: DataTypes.ENUM(...BANK_ACCOUNT_STATUSES), allowNull: false, defaultValue: 'pending_verification' },
    effectiveFrom: { type: DataTypes.DATE, allowNull: true },
    activatedAt: { type: DataTypes.DATE, allowNull: true },
    supersededAt: { type: DataTypes.DATE, allowNull: true },
    supersededById: { type: DataTypes.INTEGER, allowNull: true },
    verification: { type: DataTypes.JSONB, allowNull: true },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onDelete: 'SET NULL',
      onUpdate: 'CASCADE',
    },
  },
  {
    sequelize,
    modelName: 'InvestorBankAccount',
    tableName: 'InvestorBankAccounts',
    underscored: true,
    indexes: [
      { name: 'investor_bank_accounts_investor_idx', fields: ['investor_entity_id', 'currency'] },
      // At most one active account per investor and currency, enforced by the database.
      {
        name: 'investor_bank_accounts_one_active_uidx',
        unique: true,
        fields: ['investor_entity_id', 'currency'],
        where: { status: 'active' },
      },
    ],
  },
);

export default InvestorBankAccount;
