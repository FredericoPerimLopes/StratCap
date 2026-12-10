import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * One commitment's part of a later close's true-up of one earlier capital call.
 * `catch_up`: capital the later investor pays in for that call, and the interest on it.
 * `refund`: capital handed back to an investor who was already in, and the interest they receive.
 * A commitment's paid-in share of a call is what it paid on the call, plus its catch-up
 * rows, less its refund rows.
 */
interface EqualizationLineAttributes {
  id: number;
  closingId: number;
  commitmentId: number;
  sourceActivityId: number;
  lineType: 'catch_up' | 'refund';
  capital: string;
  interest: string;
  days: number;
  createdAt?: Date;
  updatedAt?: Date;
}

class EqualizationLine extends Model<EqualizationLineAttributes, Optional<EqualizationLineAttributes, 'id'>> implements EqualizationLineAttributes {
  public declare id: number;
  public declare closingId: number;
  public declare commitmentId: number;
  public declare sourceActivityId: number;
  public declare lineType: 'catch_up' | 'refund';
  public declare capital: string;
  public declare interest: string;
  public declare days: number;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  static associate(models: any) {
    EqualizationLine.belongsTo(models.Closing, { foreignKey: 'closingId', as: 'closing' });
    EqualizationLine.belongsTo(models.Commitment, { foreignKey: 'commitmentId', as: 'commitment' });
    EqualizationLine.belongsTo(models.CapitalActivity, { foreignKey: 'sourceActivityId', as: 'sourceActivity' });
  }
}

const money = (field: 'capital' | 'interest') => ({
  type: DataTypes.DECIMAL(20, 2),
  allowNull: false,
  defaultValue: 0,
  get(this: EqualizationLine) {
    const value = this.getDataValue(field);
    return value ? value.toString() : '0';
  },
});

EqualizationLine.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    closingId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Closings', key: 'id' } },
    commitmentId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Commitments', key: 'id' } },
    sourceActivityId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'CapitalActivities', key: 'id' } },
    lineType: { type: DataTypes.ENUM('catch_up', 'refund'), allowNull: false },
    capital: money('capital'),
    interest: money('interest'),
    days: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  },
  {
    sequelize,
    modelName: 'EqualizationLine',
    tableName: 'EqualizationLines',
    indexes: [{ fields: ['closing_id'] }, { fields: ['commitment_id'] }, { fields: ['source_activity_id'] }],
  }
);

export default EqualizationLine;
export { EqualizationLine };
