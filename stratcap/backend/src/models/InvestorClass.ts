import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

interface InvestorClassAttributes {
  id: number;
  fundId: number;
  name: string;
  code: string;
  description?: string | null;
  managementFeeRate: string;
  carriedInterestRate: string;
  preferredReturnRate: string;
  catchUpRate?: string | null;
  feeSchedule?: Record<string, any> | null;
  waterfallStructure?: Record<string, any> | null;
  minCommitment?: string | null;
  maxCommitment?: string | null;
  isDefault: boolean;
  priority: number;
  settings?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface InvestorClassCreationAttributes extends Optional<InvestorClassAttributes, 'id' | 'isDefault' | 'priority' | 'createdAt' | 'updatedAt'> {}

class InvestorClass extends Model<InvestorClassAttributes, InvestorClassCreationAttributes> implements InvestorClassAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare name: string;
  public declare code: string;
  public declare description?: string | null;
  public declare managementFeeRate: string;
  public declare carriedInterestRate: string;
  public declare preferredReturnRate: string;
  public declare catchUpRate?: string | null;
  public declare feeSchedule?: Record<string, any> | null;
  public declare waterfallStructure?: Record<string, any> | null;
  public declare minCommitment?: string | null;
  public declare maxCommitment?: string | null;
  public declare isDefault: boolean;
  public declare priority: number;
  public declare settings?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  static associate(models: any) {
    InvestorClass.belongsTo(models.Fund, {
      foreignKey: 'fundId',
      as: 'fund',
    });
    InvestorClass.hasMany(models.Commitment, {
      foreignKey: 'investorClassId',
      as: 'commitments',
    });
  }
}

InvestorClass.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Funds',
        key: 'id',
      },
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    code: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    managementFeeRate: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: false,
      get() {
        const value = this.getDataValue('managementFeeRate');
        return value ? value.toString() : '0';
      },
    },
    carriedInterestRate: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: false,
      get() {
        const value = this.getDataValue('carriedInterestRate');
        return value ? value.toString() : '0';
      },
    },
    preferredReturnRate: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: false,
      get() {
        const value = this.getDataValue('preferredReturnRate');
        return value ? value.toString() : '0';
      },
    },
    catchUpRate: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: true,
      get() {
        const value = this.getDataValue('catchUpRate');
        return value ? value.toString() : null;
      },
    },
    feeSchedule: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    waterfallStructure: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    minCommitment: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('minCommitment');
        return value ? value.toString() : null;
      },
    },
    maxCommitment: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('maxCommitment');
        return value ? value.toString() : null;
      },
    },
    isDefault: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    priority: {
      type: DataTypes.INTEGER,
      defaultValue: 0,
    },
    settings: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'InvestorClass',
    tableName: 'InvestorClasses',
    indexes: [
      {
        unique: true,
        fields: ['fund_id', 'code'],
      },
    ],
  }
);

export default InvestorClass;
export { InvestorClass };