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
  approvedAt?: Date | null;
  approvedBy?: number | null;
  disabledAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type AccountStatus = 'active' | 'pending' | 'disabled';

interface UserCreationAttributes extends Optional<UserAttributes, 'id' | 'isActive' | 'mfaEnabled' | 'mfaSecret' | 'mfaBackupCodes' | 'passwordChangedAt' | 'approvedAt' | 'approvedBy' | 'disabledAt' | 'createdAt' | 'updatedAt'> {}

class User extends Model<UserAttributes, UserCreationAttributes> implements UserAttributes {
  public declare id: number;
  public declare email: string;
  public declare password: string;
  public declare firstName: string;
  public declare lastName: string;
  public declare role: 'admin' | 'manager' | 'analyst' | 'viewer';
  public declare isActive: boolean;
  public declare mfaSecret?: string;
  public declare mfaEnabled: boolean;
  public declare mfaBackupCodes?: string;
  public declare lastLogin?: Date;
  public declare passwordResetToken?: string;
  public declare passwordResetExpires?: Date;
  public declare passwordChangedAt?: Date;
  public declare approvedAt?: Date | null;
  public declare approvedBy?: number | null;
  public declare disabledAt?: Date | null;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Instance methods
  public async validatePassword(password: string): Promise<boolean> {
    return bcrypt.compare(password, this.password);
  }

  // isActive alone decides whether the account may sign in. An inactive account is pending until
  // an admin has approved or disabled it once.
  public get accountStatus(): AccountStatus {
    if (this.isActive) return 'active';
    return this.disabledAt || this.approvedAt ? 'disabled' : 'pending';
  }

  // What leaves the API never carries the password hash, the two-step secret or a reset token.
  public toJSON(): object {
    const { password, mfaSecret, mfaBackupCodes, passwordResetToken, passwordResetExpires, ...safe } = this.get() as any;
    return { ...safe, status: this.accountStatus };
  }

  public get fullName(): string {
    return `${this.firstName} ${this.lastName}`;
  }

  // Associations
  static associate(models: any) {
    User.belongsToMany(models.FundFamily, {
      through: 'UserFundFamilies',
      as: 'fundFamilies',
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
    approvedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    approvedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    disabledAt: {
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