import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';
import { CashFlowInput, TermsInput } from '../services/scenarioEngine';

interface WaterfallScenarioAttributes {
  id: number;
  fundId: number;
  name: string;
  description?: string | null;
  terms: TermsInput;
  // The scenario's own copy of the cash flows: actuals taken from the fund when it was built, plus projections.
  cashFlows: CashFlowInput[];
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

interface WaterfallScenarioCreationAttributes extends Optional<WaterfallScenarioAttributes, 'id' | 'createdAt' | 'updatedAt'> {}

/**
 * A saved what-if: waterfall terms and dated cash flows for one fund. Results are
 * not stored. They are computed from these two on every read, so they cannot go stale.
 */
class WaterfallScenario extends Model<WaterfallScenarioAttributes, WaterfallScenarioCreationAttributes> implements WaterfallScenarioAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare name: string;
  public declare description?: string | null;
  public declare terms: TermsInput;
  public declare cashFlows: CashFlowInput[];
  public declare createdBy?: number | null;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  static associate(models: any) {
    WaterfallScenario.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund' });
    WaterfallScenario.belongsTo(models.User, { foreignKey: 'createdBy', as: 'creator' });
  }
}

WaterfallScenario.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' }, onDelete: 'CASCADE' },
    name: { type: DataTypes.STRING, allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    terms: { type: DataTypes.JSONB, allowNull: false },
    cashFlows: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    createdBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
  },
  {
    sequelize,
    modelName: 'WaterfallScenario',
    tableName: 'WaterfallScenarios',
    indexes: [{ fields: ['fund_id'] }],
  }
);

export default WaterfallScenario;
