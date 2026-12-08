import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

interface CommitmentAttributes {
  id: number;
  fundId: number;
  investorEntityId: number;
  investorClassId: number;
  commitmentAmount: string;
  commitmentDate: Date;
  closingId?: number;
  status: 'pending' | 'active' | 'suspended' | 'terminated';
  sideLetterTerms?: Record<string, any>;
  feeOverrides?: Record<string, any>;
  capitalCalled: string;
  capitalReturned: string;
  unfundedCommitment: string;
  preferredReturn: string;
  carriedInterest: string;
  lastUpdated?: Date;
  notes?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface CommitmentCreationAttributes extends Optional<CommitmentAttributes, 'id' | 'status' | 'capitalCalled' | 'capitalReturned' | 'unfundedCommitment' | 'preferredReturn' | 'carriedInterest' | 'createdAt' | 'updatedAt'> {}

class Commitment extends Model<CommitmentAttributes, CommitmentCreationAttributes> implements CommitmentAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare investorEntityId: number;
  public declare investorClassId: number;
  public declare commitmentAmount: string;
  public declare commitmentDate: Date;
  public declare closingId?: number;
  public declare status: 'pending' | 'active' | 'suspended' | 'terminated';
  public declare sideLetterTerms?: Record<string, any>;
  public declare feeOverrides?: Record<string, any>;
  public declare capitalCalled: string;
  public declare capitalReturned: string;
  public declare unfundedCommitment: string;
  public declare preferredReturn: string;
  public declare carriedInterest: string;
  public declare lastUpdated?: Date;
  public declare notes?: string;
  public declare metadata?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Association properties
  public declare readonly fund?: any;
  public declare readonly investorEntity?: any;
  public declare readonly investorClass?: any;
  public declare readonly closing?: any;
  public declare readonly transactions?: any[];

  // Associations
  static associate(models: any) {
    Commitment.belongsTo(models.Fund, {
      foreignKey: 'fundId',
      as: 'fund',
    });
    Commitment.belongsTo(models.InvestorEntity, {
      foreignKey: 'investorEntityId',
      as: 'investorEntity',
    });
    Commitment.belongsTo(models.InvestorClass, {
      foreignKey: 'investorClassId',
      as: 'investorClass',
    });
    Commitment.belongsTo(models.Closing, {
      foreignKey: 'closingId',
      as: 'closing',
    });
    Commitment.hasMany(models.Transaction, {
      foreignKey: 'commitmentId',
      as: 'transactions',
    });
  }
}

Commitment.init(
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
    commitmentAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('commitmentAmount');
        return value ? value.toString() : '0';
      },
    },
    commitmentDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    closingId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'Closings',
        key: 'id',
      },
    },
    status: {
      type: DataTypes.ENUM('pending', 'active', 'suspended', 'terminated'),
      defaultValue: 'active',
    },
    sideLetterTerms: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    feeOverrides: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    capitalCalled: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('capitalCalled');
        return value ? value.toString() : '0';
      },
    },
    capitalReturned: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('capitalReturned');
        return value ? value.toString() : '0';
      },
    },
    unfundedCommitment: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('unfundedCommitment');
        return value ? value.toString() : '0';
      },
    },
    preferredReturn: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('preferredReturn');
        return value ? value.toString() : '0';
      },
    },
    carriedInterest: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('carriedInterest');
        return value ? value.toString() : '0';
      },
    },
    lastUpdated: {
      type: DataTypes.DATE,
      allowNull: true,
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
    modelName: 'Commitment',
    tableName: 'Commitments',
    indexes: [
      {
        fields: ['fund_id'],
      },
      {
        fields: ['investor_entity_id'],
      },
      {
        fields: ['investor_class_id'],
      },
      {
        fields: ['status'],
      },
    ],
  }
);

export default Commitment;
export { Commitment };