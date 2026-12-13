import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export type SignatureRole = 'lp' | 'gp';
export type SignatureStatus = 'valid' | 'invalidated';

interface SubscriptionSignatureAttributes {
  id: number;
  applicationId: number;
  role: SignatureRole;
  provider: string;
  signerUserId: number;
  signerName: string;
  signerEmail?: string | null;
  signerTitle?: string | null;
  signedAt: Date;
  ipAddress?: string | null;
  userAgent?: string | null;
  /** SHA-256 of the exact agreement bytes presented to the signer. */
  documentSha256: string;
  /** Hash of the application data the agreement was rendered from. */
  dataHash: string;
  consentVersion: string;
  consentTextSha256: string;
  intentConfirmed: boolean;
  reauthenticated: boolean;
  status: SignatureStatus;
  invalidatedAt?: Date | null;
  invalidatedReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type CreationAttributes = Optional<SubscriptionSignatureAttributes, 'id' | 'provider' | 'status' | 'createdAt' | 'updatedAt'>;

class SubscriptionSignature
  extends Model<SubscriptionSignatureAttributes, CreationAttributes>
  implements SubscriptionSignatureAttributes {
  public id!: number;
  public applicationId!: number;
  public role!: SignatureRole;
  public provider!: string;
  public signerUserId!: number;
  public signerName!: string;
  public signerEmail?: string | null;
  public signerTitle?: string | null;
  public signedAt!: Date;
  public ipAddress?: string | null;
  public userAgent?: string | null;
  public documentSha256!: string;
  public dataHash!: string;
  public consentVersion!: string;
  public consentTextSha256!: string;
  public intentConfirmed!: boolean;
  public reauthenticated!: boolean;
  public status!: SignatureStatus;
  public invalidatedAt?: Date | null;
  public invalidatedReason?: string | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  static associate(models: any) {
    SubscriptionSignature.belongsTo(models.SubscriptionApplication, { foreignKey: 'applicationId', as: 'application' });
    SubscriptionSignature.belongsTo(models.User, { foreignKey: 'signerUserId', as: 'signer' });
  }
}

SubscriptionSignature.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    applicationId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'SubscriptionApplications', key: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'CASCADE',
    },
    role: { type: DataTypes.STRING(8), allowNull: false, validate: { isIn: [['lp', 'gp']] } },
    provider: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'builtin' },
    signerUserId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Users', key: 'id' } },
    signerName: { type: DataTypes.STRING(255), allowNull: false },
    signerEmail: { type: DataTypes.STRING(255), allowNull: true },
    signerTitle: { type: DataTypes.STRING(255), allowNull: true },
    signedAt: { type: DataTypes.DATE, allowNull: false },
    ipAddress: { type: DataTypes.STRING(64), allowNull: true },
    userAgent: { type: DataTypes.TEXT, allowNull: true },
    documentSha256: { type: DataTypes.STRING(64), allowNull: false },
    dataHash: { type: DataTypes.STRING(64), allowNull: false },
    consentVersion: { type: DataTypes.STRING(32), allowNull: false },
    consentTextSha256: { type: DataTypes.STRING(64), allowNull: false },
    intentConfirmed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    reauthenticated: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    status: {
      type: DataTypes.STRING(16),
      allowNull: false,
      defaultValue: 'valid',
      validate: { isIn: [['valid', 'invalidated']] },
    },
    invalidatedAt: { type: DataTypes.DATE, allowNull: true },
    invalidatedReason: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    sequelize,
    modelName: 'SubscriptionSignature',
    tableName: 'SubscriptionSignatures',
    indexes: [{ name: 'subscription_signatures_application_id', fields: ['application_id'] }],
  },
);

export default SubscriptionSignature;
export { SubscriptionSignature };
