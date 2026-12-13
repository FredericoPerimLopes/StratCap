import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export interface RevokedTokenAttributes {
  /** The token's `jti` claim. */
  jti: string;
  userId?: number | null;
  tokenType: string;
  expiresAt: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export type RevokedTokenCreationAttributes = Optional<
  RevokedTokenAttributes,
  'userId' | 'tokenType' | 'createdAt' | 'updatedAt'
>;

/** Durable deny-list of individual JWTs, used when Redis is absent or unreachable. */
class RevokedToken
  extends Model<RevokedTokenAttributes, RevokedTokenCreationAttributes>
  implements RevokedTokenAttributes
{
  public jti!: string;
  public userId?: number | null;
  public tokenType!: string;
  public expiresAt!: Date;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;
}

RevokedToken.init(
  {
    jti: {
      type: DataTypes.STRING(64),
      primaryKey: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'CASCADE',
    },
    tokenType: {
      type: DataTypes.STRING(10),
      allowNull: false,
      defaultValue: 'access',
    },
    expiresAt: {
      type: DataTypes.DATE,
      allowNull: false,
    },
  },
  {
    sequelize,
    modelName: 'RevokedToken',
    tableName: 'RevokedTokens',
    indexes: [{ name: 'revoked_tokens_expires_at', fields: ['expires_at'] }],
  }
);

export default RevokedToken;
