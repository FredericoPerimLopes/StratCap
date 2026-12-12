import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export interface InvestorHighWaterMarkAttributes {
  id: number;
  fundId: number;
  shareClassId: number;
  investorEntityId: number;
  seriesCode: string;
  subscriptionDate: Date | string;
  lockUpExpiryDate?: Date | string | null;
  currentShares: string;
  investedCapital: string;
  highWaterMarkNav: string;
  lastCrystallizedNav?: string | null;
  lossCarryforward: string;
  sidePocketBalance: string;
  crystallizedPerformanceFee: string;
  lastCrystallizationDate?: Date | string | null;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface InvestorHighWaterMarkCreationAttributes
  extends Optional<
    InvestorHighWaterMarkAttributes,
    | 'id'
    | 'seriesCode'
    | 'currentShares'
    | 'investedCapital'
    | 'lossCarryforward'
    | 'sidePocketBalance'
    | 'crystallizedPerformanceFee'
    | 'createdAt'
    | 'updatedAt'
  > {}

const decimalGetter = (field: keyof InvestorHighWaterMarkAttributes, nullable = false) =>
  function (this: Model): string | null {
    const value = this.getDataValue(field as any);
    if (value === null || value === undefined) return nullable ? null : '0';
    return value.toString();
  };

class InvestorHighWaterMark
  extends Model<InvestorHighWaterMarkAttributes, InvestorHighWaterMarkCreationAttributes>
  implements InvestorHighWaterMarkAttributes {
  public id!: number;
  public fundId!: number;
  public shareClassId!: number;
  public investorEntityId!: number;
  public seriesCode!: string;
  public subscriptionDate!: Date | string;
  public lockUpExpiryDate?: Date | string | null;
  public currentShares!: string;
  public investedCapital!: string;
  public highWaterMarkNav!: string;
  public lastCrystallizedNav?: string | null;
  public lossCarryforward!: string;
  public sidePocketBalance!: string;
  public crystallizedPerformanceFee!: string;
  public lastCrystallizationDate?: Date | string | null;
  public metadata?: Record<string, any>;
  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    InvestorHighWaterMark.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    if (models.HedgeShareClass) {
      InvestorHighWaterMark.belongsTo(models.HedgeShareClass, { foreignKey: 'shareClassId', as: 'shareClass' });
    }
    if (models.InvestorEntity) {
      InvestorHighWaterMark.belongsTo(models.InvestorEntity, { foreignKey: 'investorEntityId', as: 'investorEntity' });
    }
  }
}

InvestorHighWaterMark.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'Funds', key: 'id' },
    },
    shareClassId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'HedgeShareClasses', key: 'id' },
    },
    investorEntityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: { model: 'InvestorEntities', key: 'id' },
    },
    seriesCode: { type: DataTypes.STRING, allowNull: false, defaultValue: 'MAIN' },
    subscriptionDate: { type: DataTypes.DATE, allowNull: false },
    lockUpExpiryDate: { type: DataTypes.DATE, allowNull: true },
    currentShares: {
      type: DataTypes.DECIMAL(20, 6),
      allowNull: false,
      defaultValue: '0.000000',
      get: decimalGetter('currentShares'),
    },
    investedCapital: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('investedCapital'),
    },
    highWaterMarkNav: {
      type: DataTypes.DECIMAL(18, 6),
      allowNull: false,
      get: decimalGetter('highWaterMarkNav'),
    },
    lastCrystallizedNav: {
      type: DataTypes.DECIMAL(18, 6),
      allowNull: true,
      get: decimalGetter('lastCrystallizedNav', true),
    },
    lossCarryforward: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('lossCarryforward'),
    },
    sidePocketBalance: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('sidePocketBalance'),
    },
    crystallizedPerformanceFee: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      defaultValue: '0.00',
      get: decimalGetter('crystallizedPerformanceFee'),
    },
    lastCrystallizationDate: { type: DataTypes.DATE, allowNull: true },
    metadata: { type: DataTypes.JSONB, allowNull: true, defaultValue: {} },
  },
  {
    sequelize,
    modelName: 'InvestorHighWaterMark',
    tableName: 'InvestorHighWaterMarks',
    indexes: [
      {
        unique: true,
        fields: ['fund_id', 'share_class_id', 'investor_entity_id', 'series_code'],
      },
    ],
  }
);

export default InvestorHighWaterMark;
export { InvestorHighWaterMark };
