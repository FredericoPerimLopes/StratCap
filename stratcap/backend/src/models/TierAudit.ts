import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';
import { Decimal } from 'decimal.js';

interface TierAuditAttributes {
  id: number;
  waterfallCalculationId: number;
  waterfallTierId: number;
  stepNumber: number;
  stepName: string;
  stepType: 'calculation' | 'allocation' | 'validation' | 'adjustment';
  inputAmount: string;
  outputAmount: string;
  formula: string;
  description: string;
  calculations: Record<string, any>;
  intermediateResults: Record<string, any>;
  allocationBreakdown: Record<string, any>;
  validationResults: Record<string, any>;
  isValidationPassed: boolean;
  notes?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface TierAuditCreationAttributes extends Optional<TierAuditAttributes, 'id' | 'isValidationPassed' | 'createdAt' | 'updatedAt'> {}

class TierAudit extends Model<TierAuditAttributes, TierAuditCreationAttributes> implements TierAuditAttributes {
  public declare id: number;
  public declare waterfallCalculationId: number;
  public declare waterfallTierId: number;
  public declare stepNumber: number;
  public declare stepName: string;
  public declare stepType: 'calculation' | 'allocation' | 'validation' | 'adjustment';
  public declare inputAmount: string;
  public declare outputAmount: string;
  public declare formula: string;
  public declare description: string;
  public declare calculations: Record<string, any>;
  public declare intermediateResults: Record<string, any>;
  public declare allocationBreakdown: Record<string, any>;
  public declare validationResults: Record<string, any>;
  public declare isValidationPassed: boolean;
  public declare notes?: string;
  public declare metadata?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Association properties
  public declare readonly waterfallCalculation?: any;
  public declare readonly waterfallTier?: any;

  // Virtual getters for Decimal values
  get inputAmountDecimal(): Decimal {
    return new Decimal(this.inputAmount);
  }

  get outputAmountDecimal(): Decimal {
    return new Decimal(this.outputAmount);
  }

  // Helper methods
  getDifference(): Decimal {
    return this.outputAmountDecimal.minus(this.inputAmountDecimal);
  }

  getPercentageChange(): Decimal {
    if (this.inputAmountDecimal.isZero()) {
      return new Decimal(0);
    }
    return this.getDifference().div(this.inputAmountDecimal).mul(100);
  }

  addIntermediateResult(key: string, value: any): void {
    this.intermediateResults = {
      ...this.intermediateResults,
      [key]: value,
    };
  }

  addValidationResult(check: string, passed: boolean, details?: any): void {
    this.validationResults = {
      ...this.validationResults,
      [check]: {
        passed,
        details: details || null,
        timestamp: new Date().toISOString(),
      },
    };
  }

  // Associations
  static associate(models: any) {
    TierAudit.belongsTo(models.WaterfallCalculation, {
      foreignKey: 'waterfallCalculationId',
      as: 'waterfallCalculation',
    });
    TierAudit.belongsTo(models.WaterfallTier, {
      foreignKey: 'waterfallTierId',
      as: 'waterfallTier',
    });
  }
}

TierAudit.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    waterfallCalculationId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'WaterfallCalculations',
        key: 'id',
      },
    },
    waterfallTierId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'WaterfallTiers',
        key: 'id',
      },
    },
    stepNumber: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    stepName: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    stepType: {
      type: DataTypes.ENUM('calculation', 'allocation', 'validation', 'adjustment'),
      allowNull: false,
    },
    inputAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('inputAmount');
        return value ? value.toString() : '0';
      },
    },
    outputAmount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('outputAmount');
        return value ? value.toString() : '0';
      },
    },
    formula: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    calculations: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {
        inputs: {},
        operations: [],
        outputs: {},
      },
    },
    intermediateResults: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    allocationBreakdown: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {
        lpAllocation: '0',
        gpAllocation: '0',
        investorBreakdown: {},
      },
    },
    validationResults: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    isValidationPassed: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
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
    modelName: 'TierAudit',
    tableName: 'TierAudits',
    indexes: [
      {
        fields: ['waterfall_calculation_id'],
      },
      {
        fields: ['waterfall_tier_id'],
      },
      {
        fields: ['step_number'],
      },
      {
        fields: ['step_type'],
      },
      {
        unique: true,
        fields: ['waterfall_tier_id', 'step_number'],
      },
    ],
  }
);

export default TierAudit;
export { TierAudit };