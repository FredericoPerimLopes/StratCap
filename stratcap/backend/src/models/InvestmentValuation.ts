import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export type ValuationMethod = 'market_comp' | 'dcf' | 'recent_transaction' | 'cost' | 'appraisal' | 'nav';

export const VALUATION_METHODS: ValuationMethod[] = [
  'market_comp',
  'dcf',
  'recent_transaction',
  'cost',
  'appraisal',
  'nav',
];

export interface InvestmentValuationAttributes {
  id: number;
  investmentId: number;
  fundId: number;
  valuationDate: Date | string;
  fairValue: string;
  costBasis: string;
  realizedProceeds: string;
  unrealizedGainLoss: string;
  valuationMethod: ValuationMethod;
  notes?: string;
  approvedBy?: number | null;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface InvestmentValuationCreationAttributes
  extends Optional<InvestmentValuationAttributes, 'id' | 'realizedProceeds' | 'unrealizedGainLoss' | 'valuationMethod' | 'createdAt' | 'updatedAt'> {}

const decimalGetter = (field: keyof InvestmentValuationAttributes) =>
  function (this: Model): string {
    const value = this.getDataValue(field as any);
    return value !== null && value !== undefined ? value.toString() : '0';
  };

class InvestmentValuation
  extends Model<InvestmentValuationAttributes, InvestmentValuationCreationAttributes>
  implements InvestmentValuationAttributes {
  public id!: number;
  public investmentId!: number;
  public fundId!: number;
  public valuationDate!: Date | string;
  public fairValue!: string;
  public costBasis!: string;
  public realizedProceeds!: string;
  public unrealizedGainLoss!: string;
  public valuationMethod!: ValuationMethod;
  public notes?: string;
  public approvedBy?: number | null;
  public metadata?: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  static associate(models: any) {
    InvestmentValuation.belongsTo(models.Investment, {
      foreignKey: 'investmentId',
      as: 'investment',
    });
    InvestmentValuation.belongsTo(models.Fund, {
      foreignKey: 'fundId',
      as: 'fund',
    });
  }
}

InvestmentValuation.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    investmentId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Investments',
        key: 'id',
      },
      onDelete: 'CASCADE',
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Funds',
        key: 'id',
      },
    },
    valuationDate: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    fairValue: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: 0,
      get: decimalGetter('fairValue'),
    },
    costBasis: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: 0,
      get: decimalGetter('costBasis'),
    },
    realizedProceeds: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: 0,
      get: decimalGetter('realizedProceeds'),
    },
    unrealizedGainLoss: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: 0,
      get: decimalGetter('unrealizedGainLoss'),
    },
    valuationMethod: {
      type: DataTypes.ENUM(...VALUATION_METHODS),
      allowNull: false,
      defaultValue: 'market_comp',
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    approvedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'Users',
        key: 'id',
      },
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
  },
  {
    sequelize,
    modelName: 'InvestmentValuation',
    tableName: 'InvestmentValuations',
    indexes: [
      { fields: ['investment_id'] },
      { fields: ['fund_id'] },
      { fields: ['valuation_date'] },
    ],
  }
);

export default InvestmentValuation;
export { InvestmentValuation };
