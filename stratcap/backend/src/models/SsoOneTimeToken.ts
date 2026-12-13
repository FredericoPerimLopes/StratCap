import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export type SsoOneTimeTokenKind = 'login_code' | 'saml_request' | 'saml_assertion';

export interface SsoOneTimeTokenAttributes {
  /** SHA-256 of `<kind>:<value>`; the raw code or ID is never stored. */
  keyHash: string;
  kind: SsoOneTimeTokenKind;
  value?: string | null;
  userId?: number | null;
  expiresAt: Date;
  createdAt?: Date;
}

export type SsoOneTimeTokenCreationAttributes = Optional<SsoOneTimeTokenAttributes, 'value' | 'userId' | 'createdAt'>;

/**
 * Shared single-use store for SSO: SPA exchange codes, outstanding SAML request IDs and seen SAML
 * assertion IDs. Lives in Postgres so every API replica sees the same state without Redis.
 */
class SsoOneTimeToken
  extends Model<SsoOneTimeTokenAttributes, SsoOneTimeTokenCreationAttributes>
  implements SsoOneTimeTokenAttributes
{
  public keyHash!: string;
  public kind!: SsoOneTimeTokenKind;
  public value?: string | null;
  public userId?: number | null;
  public expiresAt!: Date;
  public readonly createdAt!: Date;
}

SsoOneTimeToken.init(
  {
    keyHash: {
      type: DataTypes.STRING(64),
      primaryKey: true,
    },
    kind: {
      type: DataTypes.STRING(32),
      allowNull: false,
    },
    value: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  },
  {
    sequelize,
    modelName: 'SsoOneTimeToken',
    tableName: 'SsoOneTimeTokens',
    updatedAt: false,
    indexes: [{ name: 'sso_one_time_tokens_expires_at', fields: ['expires_at'] }],
  }
);

export default SsoOneTimeToken;
export { SsoOneTimeToken };
