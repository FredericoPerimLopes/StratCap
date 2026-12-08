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
  createdAt?: Date;
  updatedAt?: Date;
}

interface UserCreationAttributes extends Optional<UserAttributes, 'id' | 'isActive' | 'mfaEnabled' | 'mfaSecret' | 'mfaBackupCodes' | 'passwordChangedAt' | 'createdAt' | 'updatedAt'> {}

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
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Instance methods
  public async validatePassword(password: string): Promise<boolean> {
    return bcrypt.compare(password, this.password);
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