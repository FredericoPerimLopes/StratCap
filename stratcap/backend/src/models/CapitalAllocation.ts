import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

interface CapitalAllocationAttributes {
  id: number;
  capitalActivityId: number;
  commitmentId: number;
  fundId: number;
  investorEntityId: number;
  investorClassId: number;
  allocationAmount: string;
  feeAmount?: string;
  feeOutsideCommitment?: string;
  percentageOfCommitment: string;
  percentageOfTotal: string;
  allocationDate: Date;
  dueDate?: Date;
  status: 'pending' | 'notified' | 'partial' | 'paid' | 'defaulted' | 'waived';
  paidAmount?: string;
  paidDate?: Date;
  fees?: Record<string, any>;
  expenses?: Record<string, any>;
  calculations?: Record<string, any>;
  notificationsSent?: Record<string, any>;
  notes?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface CapitalAllocationCreationAttributes extends Optional<CapitalAllocationAttributes, 'id' | 'status' | 'createdAt' | 'updatedAt'> {}

class CapitalAllocation extends Model<CapitalAllocationAttributes, CapitalAllocationCreationAttributes> implements CapitalAllocationAttributes {
  public declare id: number;
  public declare capitalActivityId: number;
  public declare commitmentId: number;
  public declare fundId: number;
  public declare investorEntityId: number;
  public declare investorClassId: number;
  public declare allocationAmount: string;
  /** The part of allocationAmount that is billed management fee; the rest is the investment amount. */
  public declare feeAmount?: string;
  /** The part of feeAmount called on top of the commitment, so paying it does not use up unfunded commitment. */
  public declare feeOutsideCommitment?: string;
  public declare percentageOfCommitment: string;
  public declare percentageOfTotal: string;
  public declare allocationDate: Date;
  public declare dueDate?: Date;
  public declare status: 'pending' | 'notified' | 'partial' | 'paid' | 'defaulted' | 'waived';
  public declare paidAmount?: string;
  public declare paidDate?: Date;
  public declare fees?: Record<string, any>;
  public declare expenses?: Record<string, any>;
  public declare calculations?: Record<string, any>;
  public declare notificationsSent?: Record<string, any>;
  public declare notes?: string;
  public declare metadata?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  static associate(models: any) {
    CapitalAllocation.belongsTo(models.CapitalActivity, {
      foreignKey: 'capitalActivityId',
      as: 'capitalActivity',
    });
    CapitalAllocation.belongsTo(models.Commitment, {
      foreignKey: 'commitmentId',
      as: 'commitment',
    });
    CapitalAllocation.belongsTo(models.Fund, {
      foreignKey: 'fundId',
      as: 'fund',
    });
    CapitalAllocation.belongsTo(models.InvestorEntity, {
      foreignKey: 'investorEntityId',
      as: 'investorEntity',
    });
    CapitalAllocation.belongsTo(models.InvestorClass, {
      foreignKey: 'investorClassId',
      as: 'investorClass',
    });
  }
}

CapitalAllocation.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    capitalActivityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'CapitalActivities',
        key: 'id',
      },
    },
    commitmentId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Commitments',
        key: 'id',
      },
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Funds',
        key: 'id',
      },
    },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'InvestorEntities',
        key: 'id',
      },
    },
    investorClassId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'InvestorClasses',
        key: 'id',
      },
    },
    allocationAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('allocationAmount');
        return value ? value.toString() : '0';
      },
    },
    feeAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: 0,
      get() {
        const value = this.getDataValue('feeAmount');
        return value ? value.toString() : '0';
      },
    },
    feeOutsideCommitment: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: 0,
      get() {
        const value = this.getDataValue('feeOutsideCommitment');
        return value ? value.toString() : '0';
      },
    },
    percentageOfCommitment: {
      type: DataTypes.DECIMAL(8, 6),
      allowNull: false,
      get() {
        const value = this.getDataValue('percentageOfCommitment');
        return value ? value.toString() : '0';
      },
    },
    percentageOfTotal: {
      type: DataTypes.DECIMAL(8, 6),
      allowNull: false,
      get() {
        const value = this.getDataValue('percentageOfTotal');
        return value ? value.toString() : '0';
      },
    },
    allocationDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    dueDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('pending', 'notified', 'partial', 'paid', 'defaulted', 'waived'),
      defaultValue: 'pending',
    },
    paidAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: true,
      get() {
        const value = this.getDataValue('paidAmount');
        return value ? value.toString() : null;
      },
    },
    paidDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    fees: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    expenses: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    calculations: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    notificationsSent: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'CapitalAllocation',
    tableName: 'CapitalAllocations',
    indexes: [
      {
        fields: ['capital_activity_id'],
      },
      {
        fields: ['commitment_id'],
      },
      {
        fields: ['fund_id'],
      },
      {
        fields: ['investor_entity_id'],
      },
      {
        fields: ['status'],
      },
      {
        unique: true,
        fields: ['capital_activity_id', 'commitment_id'],
      },
    ],
  }
);

export default CapitalAllocation;
export { CapitalAllocation };