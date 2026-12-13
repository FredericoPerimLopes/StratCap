import { DataTypes, Model, Optional } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../db/database';

export const FX_RATE_TYPES = ['spot', 'closing', 'average'] as const;
export type FXRateType = typeof FX_RATE_TYPES[number];

export interface FXRateAttributes {
  id: number;
  baseCurrency: string;
  quoteCurrency: string;
  rate: string;
  rateType: FXRateType;
  effectiveDate: string;
  source: string;
  createdBy?: number | null;
  feedRunId?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type FXRateCreationAttributes = Optional<
  FXRateAttributes,
  'id' | 'rateType' | 'source' | 'createdBy' | 'feedRunId' | 'createdAt' | 'updatedAt'
>;

class FXRate extends Model<FXRateAttributes, FXRateCreationAttributes> implements FXRateAttributes {
  public id!: number;
  public baseCurrency!: string;
  public quoteCurrency!: string;
  public rate!: string;
  public rateType!: FXRateType;
  public effectiveDate!: string;
  public source!: string;
  public createdBy?: number | null;
  public feedRunId?: number | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    FXRate.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator' });
  }
}

FXRate.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    baseCurrency: {
      type: DataTypes.STRING(3),
      allowNull: false,
      set(val: string) {
        this.setDataValue('baseCurrency', String(val || '').trim().toUpperCase());
      },
    },
    quoteCurrency: {
      type: DataTypes.STRING(3),
      allowNull: false,
      set(val: string) {
        this.setDataValue('quoteCurrency', String(val || '').trim().toUpperCase());
      },
    },
    rate: {
      type: DataTypes.DECIMAL(18, 8),
      allowNull: false,
      get() {
        return this.getDataValue('rate')?.toString() || '0';
      },
      set(value: string | number | Decimal) {
        this.setDataValue('rate', new Decimal(value).toString());
      },
    },
    rateType: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: 'spot',
    },
    effectiveDate: {
      type: DataTypes.DATEONLY,
      allowNull: false,
    },
    source: {
      type: DataTypes.STRING(50),
      allowNull: false,
      defaultValue: 'manual',
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
    },
    // Set when the row was written by an automated feed run (source = provider id).
    feedRunId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'FXFeedRuns', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
  },
  {
    sequelize,
    modelName: 'FXRate',
    tableName: 'FXRates',
    underscored: true,
    indexes: [
      { unique: true, fields: ['base_currency', 'quote_currency', 'rate_type', 'effective_date'] },
      { fields: ['base_currency', 'quote_currency', 'effective_date'] },
    ],
  }
);

export default FXRate;
export { FXRate };
