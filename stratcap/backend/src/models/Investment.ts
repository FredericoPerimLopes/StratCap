import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

interface InvestmentAttributes {
  id: number;
  fundId: number;
  name: string;
  code: string;
  investmentType: 'equity' | 'debt' | 'hybrid' | 'other';
  sector?: string;
  subSector?: string;
  geography?: string;
  investmentDate: Date;
  initialCost: string;
  currentValue: string;
  realizedValue: string;
  unrealizedValue: string;
  totalValue: string;
  multiple: string;
  irr?: string;
  status: 'active' | 'partially_exited' | 'fully_exited' | 'written_off';
  exitDate?: Date;
  holdingPeriod?: number; // in months
  description?: string;
  notes?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface InvestmentCreationAttributes extends Optional<InvestmentAttributes, 'id' | 'currentValue' | 'realizedValue' | 'unrealizedValue' | 'totalValue' | 'multiple' | 'status' | 'createdAt' | 'updatedAt'> {}

class Investment extends Model<InvestmentAttributes, InvestmentCreationAttributes> implements InvestmentAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare name: string;
  public declare code: string;
  public declare investmentType: 'equity' | 'debt' | 'hybrid' | 'other';
  public declare sector?: string;
  public declare subSector?: string;
  public declare geography?: string;
  public declare investmentDate: Date;
  public declare initialCost: string;
  public declare currentValue: string;
  public declare realizedValue: string;
  public declare unrealizedValue: string;
  public declare totalValue: string;
  public declare multiple: string;
  public declare irr?: string;
  public declare status: 'active' | 'partially_exited' | 'fully_exited' | 'written_off';
  public declare exitDate?: Date;
  public declare holdingPeriod?: number;
  public declare description?: string;
  public declare notes?: string;
  public declare metadata?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  static associate(models: any) {
    Investment.belongsTo(models.Fund, {
      foreignKey: 'fundId',
      as: 'fund',
    });
  }
}

Investment.init(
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
    investmentType: {
      type: DataTypes.ENUM('equity', 'debt', 'hybrid', 'other'),
      allowNull: false,
    },
    sector: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    subSector: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    geography: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    investmentDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    initialCost: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('initialCost');
        return value ? value.toString() : '0';
      },
    },
    currentValue: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('currentValue');
        return value ? value.toString() : '0';
      },
    },
    realizedValue: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('realizedValue');
        return value ? value.toString() : '0';
      },
    },
    unrealizedValue: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('unrealizedValue');
        return value ? value.toString() : '0';
      },
    },
    totalValue: {
      type: DataTypes.DECIMAL(20, 2),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('totalValue');
        return value ? value.toString() : '0';
      },
    },
    multiple: {
      type: DataTypes.DECIMAL(10, 4),
      defaultValue: 0,
      get() {
        const value = this.getDataValue('multiple');
        return value ? value.toString() : '0';
      },
    },
    irr: {
      type: DataTypes.DECIMAL(10, 4),
      allowNull: true,
      get() {
        const value = this.getDataValue('irr');
        return value ? value.toString() : null;
      },
    },
    status: {
      type: DataTypes.ENUM('active', 'partially_exited', 'fully_exited', 'written_off'),
      defaultValue: 'active',
    },
    exitDate: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    holdingPeriod: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    description: {
      type: DataTypes.TEXT,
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
    modelName: 'Investment',
    tableName: 'Investments',
    indexes: [
      {
        fields: ['fund_id'],
      },
      {
        unique: true,
        fields: ['fund_id', 'code'],
      },
      {
        fields: ['status'],
      },
      {
        fields: ['sector'],
      },
    ],
  }
);

export default Investment;
export { Investment };