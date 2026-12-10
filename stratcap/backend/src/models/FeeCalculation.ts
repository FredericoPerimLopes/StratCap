import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';
import { Decimal } from 'decimal.js';

interface FeeCalculationAttributes {
  id: number;
  fundId: number;
  periodStartDate: Date;
  periodEndDate: Date;
  calculationDate: Date;
  feeType: 'management' | 'carried_interest' | 'other';
  basis: 'nav' | 'commitments' | 'invested_capital' | 'distributions';
  basisAmount: string; // Using string for Decimal
  feeRate: string;
  grossFeeAmount: string;
  netFeeAmount: string; // After offsets and waivers
  status: 'calculated' | 'posted' | 'billed' | 'paid' | 'reversed';
  isAccrual: boolean;
  capitalActivityId?: number | null;
  billedAt?: Date | null;
  paidAt?: Date | null;
  description?: string;
  calculationMethod?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface FeeCalculationCreationAttributes extends Optional<FeeCalculationAttributes, 'id' | 'status' | 'isAccrual' | 'createdAt' | 'updatedAt'> {}

class FeeCalculation extends Model<FeeCalculationAttributes, FeeCalculationCreationAttributes> implements FeeCalculationAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare periodStartDate: Date;
  public declare periodEndDate: Date;
  public declare calculationDate: Date;
  public declare feeType: 'management' | 'carried_interest' | 'other';
  public declare basis: 'nav' | 'commitments' | 'invested_capital' | 'distributions';
  public declare basisAmount: string;
  public declare feeRate: string;
  public declare grossFeeAmount: string;
  public declare netFeeAmount: string;
  public declare status: 'calculated' | 'posted' | 'billed' | 'paid' | 'reversed';
  public declare isAccrual: boolean;
  /** The capital call the fee is billed in, while it is billed or was paid through one. */
  public declare capitalActivityId?: number | null;
  public declare billedAt?: Date | null;
  public declare paidAt?: Date | null;
  public declare description?: string;
  public declare calculationMethod?: string;
  public declare metadata?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Association properties
  public declare readonly offsets?: any[];
  public declare readonly waivers?: any[];
  public declare readonly charges?: any[];
  public declare readonly capitalCall?: any;

  // Virtual getters for Decimal values
  get basisAmountDecimal(): Decimal {
    return new Decimal(this.basisAmount);
  }

  get feeRateDecimal(): Decimal {
    return new Decimal(this.feeRate);
  }

  get grossFeeAmountDecimal(): Decimal {
    return new Decimal(this.grossFeeAmount);
  }

  get netFeeAmountDecimal(): Decimal {
    return new Decimal(this.netFeeAmount);
  }

  // Associations
  static associate(models: any) {
    FeeCalculation.belongsTo(models.Fund, {
      foreignKey: 'fundId',
      as: 'fund',
    });
    FeeCalculation.belongsTo(models.CapitalActivity, {
      foreignKey: 'capitalActivityId',
      as: 'capitalCall',
    });
    FeeCalculation.hasMany(models.FeeCharge, {
      foreignKey: 'feeCalculationId',
      as: 'charges',
    });
    FeeCalculation.hasMany(models.FeeOffset, {
      foreignKey: 'feeCalculationId',
      as: 'offsets',
    });
    FeeCalculation.hasMany(models.FeeWaiver, {
      foreignKey: 'feeCalculationId',
      as: 'waivers',
    });
  }
}

FeeCalculation.init(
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
    periodStartDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    periodEndDate: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    calculationDate: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    feeType: {
      type: DataTypes.ENUM('management', 'carried_interest', 'other'),
      allowNull: false,
    },
    basis: {
      type: DataTypes.ENUM('nav', 'commitments', 'invested_capital', 'distributions'),
      allowNull: false,
    },
    basisAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('basisAmount');
        return value ? value.toString() : '0';
      },
    },
    feeRate: {
      type: DataTypes.DECIMAL(5, 4),
      allowNull: false,
      get() {
        const value = this.getDataValue('feeRate');
        return value ? value.toString() : '0';
      },
    },
    grossFeeAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('grossFeeAmount');
        return value ? value.toString() : '0';
      },
    },
    netFeeAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('netFeeAmount');
        return value ? value.toString() : '0';
      },
    },
    status: {
      type: DataTypes.ENUM('calculated', 'posted', 'billed', 'paid', 'reversed'),
      defaultValue: 'calculated',
    },
    capitalActivityId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'CapitalActivities',
        key: 'id',
      },
    },
    billedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    paidAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    isAccrual: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    calculationMethod: {
      type: DataTypes.STRING,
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
    modelName: 'FeeCalculation',
    tableName: 'FeeCalculations',
    indexes: [
      {
        fields: ['fund_id', 'period_start_date', 'period_end_date', 'fee_type'],
      },
      {
        fields: ['calculation_date'],
      },
      {
        fields: ['status'],
      },
      {
        fields: ['capital_activity_id'],
      },
    ],
  }
);

export default FeeCalculation;
export { FeeCalculation };