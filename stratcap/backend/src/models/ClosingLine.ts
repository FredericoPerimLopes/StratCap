import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * What one close adds to a fund: a new commitment, or an increase of a commitment that
 * was already there. The commitment row holds the investor and class; this row holds
 * the amount that came in at this close.
 */
interface ClosingLineAttributes {
  id: number;
  closingId: number;
  commitmentId: number;
  lineType: 'new' | 'increase';
  amount: string;
  createdAt?: Date;
  updatedAt?: Date;
}

class ClosingLine extends Model<ClosingLineAttributes, Optional<ClosingLineAttributes, 'id'>> implements ClosingLineAttributes {
  public declare id: number;
  public declare closingId: number;
  public declare commitmentId: number;
  public declare lineType: 'new' | 'increase';
  public declare amount: string;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;
  public declare readonly commitment?: any;

  static associate(models: any) {
    ClosingLine.belongsTo(models.Closing, { foreignKey: 'closingId', as: 'closing' });
    ClosingLine.belongsTo(models.Commitment, { foreignKey: 'commitmentId', as: 'commitment' });
    models.Closing.hasMany(ClosingLine, { foreignKey: 'closingId', as: 'lines' });
  }
}

ClosingLine.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    closingId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Closings', key: 'id' } },
    commitmentId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Commitments', key: 'id' } },
    lineType: { type: DataTypes.ENUM('new', 'increase'), allowNull: false },
    amount: {
      type: DataTypes.DECIMAL(20, 2),
      allowNull: false,
      get() {
        const value = this.getDataValue('amount');
        return value ? value.toString() : '0';
      },
    },
  },
  {
    sequelize,
    modelName: 'ClosingLine',
    tableName: 'ClosingLines',
    indexes: [{ unique: true, fields: ['closing_id', 'commitment_id'] }, { fields: ['commitment_id'] }],
  }
);

export default ClosingLine;
export { ClosingLine };
