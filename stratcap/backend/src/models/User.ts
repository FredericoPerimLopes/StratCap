import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';
import bcrypt from 'bcrypt';

interface UserAttributes {
  id: number;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  role: 'admin' | 'manager' | 'analyst' | 'viewer';
  isActive: boolean;
  mfaSecret?: string;
  mfaEnabled: boolean;
  mfaBackupCodes?: string;
  lastLogin?: Date;
  passwordResetToken?: string;
  passwordResetExpires?: Date;
  passwordChangedAt?: Date;
  /** LP portal link: the investor entity this login belongs to (null for internal staff). */
  investorEntityId?: number | null;
  /** Every token issued before this instant is rejected (logout-all, password change, deactivation). */
  tokensInvalidBefore?: Date | null;
  /** SSO identity: stable IdP key + subject; returning SSO users are matched on these, never on email. */
  ssoProvider?: string | null;
  ssoSubject?: string | null;
  ssoLinkedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

interface UserCreationAttributes extends Optional<UserAttributes, 'id' | 'isActive' | 'mfaEnabled' | 'mfaSecret' | 'mfaBackupCodes' | 'passwordChangedAt' | 'investorEntityId' | 'tokensInvalidBefore' | 'ssoProvider' | 'ssoSubject' | 'ssoLinkedAt' | 'createdAt' | 'updatedAt'> {}

/** Credential fields never included when a user is serialized. */
const SECRET_FIELDS = ['password', 'mfaSecret', 'mfaBackupCodes', 'passwordResetToken', 'passwordResetExpires'] as const;

class User extends Model<UserAttributes, UserCreationAttributes> implements UserAttributes {
  public id!: number;
  public email!: string;
  public password!: string;
  public firstName!: string;
  public lastName!: string;
  public role!: 'admin' | 'manager' | 'analyst' | 'viewer';
  public isActive!: boolean;
  public mfaSecret?: string;
  public mfaEnabled!: boolean;
  public mfaBackupCodes?: string;
  public lastLogin?: Date;
  public passwordResetToken?: string;
  public passwordResetExpires?: Date;
  public passwordChangedAt?: Date;
  public investorEntityId?: number | null;
  public tokensInvalidBefore?: Date | null;
  public ssoProvider?: string | null;
  public ssoSubject?: string | null;
  public ssoLinkedAt?: Date | null;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  // Instance methods
  public async validatePassword(password: string): Promise<boolean> {
    return bcrypt.compare(password, this.password);
  }

  public get fullName(): string {
    return `${this.firstName} ${this.lastName}`;
  }

  public toJSON(): object {
    const values: Record<string, unknown> = { ...this.get({ plain: true }) };
    for (const field of SECRET_FIELDS) delete values[field];
    return values;
  }

  // Associations
  static associate(models: any) {
    User.belongsToMany(models.FundFamily, {
      through: 'UserFundFamilies',
      as: 'fundFamilies',
    });
    User.belongsTo(models.InvestorEntity, {
      foreignKey: 'investorEntityId',
      as: 'investorEntity',
    });
  }
}

User.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    email: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
      validate: {
        isEmail: true,
      },
    },
    password: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    firstName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    lastName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    role: {
      type: DataTypes.ENUM('admin', 'manager', 'analyst', 'viewer'),
      allowNull: false,
      defaultValue: 'viewer',
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    mfaSecret: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    mfaEnabled: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    lastLogin: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    passwordResetToken: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    passwordResetExpires: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    mfaBackupCodes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    passwordChangedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'InvestorEntities', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
    tokensInvalidBefore: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    ssoProvider: {
      type: DataTypes.STRING(512),
      allowNull: true,
      unique: 'users_sso_provider_subject_uidx',
    },
    ssoSubject: {
      type: DataTypes.STRING(255),
      allowNull: true,
      unique: 'users_sso_provider_subject_uidx',
    },
    ssoLinkedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'User',
    tableName: 'Users',
    hooks: {
      beforeCreate: async (user: User) => {
        if (user.password) {
          const salt = await bcrypt.genSalt(10);
          user.password = await bcrypt.hash(user.password, salt);
        }
      },
      beforeUpdate: async (user: User) => {
        if (user.changed('password')) {
          const salt = await bcrypt.genSalt(10);
          user.password = await bcrypt.hash(user.password, salt);
        }
      },
    },
  }
);

export default User;
export { User, UserAttributes, UserCreationAttributes };