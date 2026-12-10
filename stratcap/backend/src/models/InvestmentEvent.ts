import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * What happened to a portfolio investment, in order. The investment's value, realized proceeds
 * and status are derived from these rows, so a value on any past date can be replayed.
 * - valuation: `amount` is the fair value of what the fund still holds on `eventDate`.
 * - realization: `amount` is cash received; `remainingValue` is the fair value still held after it
 *   (0 for a full exit).
 * - write_off: what is still held is worth 0 from `eventDate`.
 */
export type InvestmentEventType = 'valuation' | 'realization' | 'write_off';

interface InvestmentEventAttributes {
  id: number;
  investmentId: number;
  fundId: number;
  eventType: InvestmentEventType;
  eventDate: string;
  amount: string;
  remainingValue?: string | null;
  method?: string | null;
  notes?: string | null;
  createdBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type InvestmentEventCreation = Optional<InvestmentEventAttributes, 'id' | 'remainingValue' | 'method' | 'notes' | 'createdBy' | 'createdAt' | 'updatedAt'>;

class InvestmentEvent extends Model<InvestmentEventAttributes, InvestmentEventCreation> implements InvestmentEventAttributes {
  public declare id: number;
  public declare investmentId: number;
  public declare fundId: number;
  public declare eventType: InvestmentEventType;
  public declare eventDate: string;
  public declare amount: string;
  public declare remainingValue?: string | null;
  public declare method?: string | null;
  public declare notes?: string | null;
  public declare createdBy?: number | null;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  static associate(models: any) {
    InvestmentEvent.belongsTo(models.Investment, { foreignKey: 'investmentId', as: 'investment' });
    models.Investment.hasMany(InvestmentEvent, { foreignKey: 'investmentId', as: 'events' });
  }
}

InvestmentEvent.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    investmentId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Investments', key: 'id' } },
    fundId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' } },
    eventType: { type: DataTypes.ENUM('valuation', 'realization', 'write_off'), allowNull: false },
    eventDate: { type: DataTypes.DATEONLY, allowNull: false },
    amount: { type: DataTypes.DECIMAL(20, 2), allowNull: false, defaultValue: 0 },
    remainingValue: { type: DataTypes.DECIMAL(20, 2), allowNull: true },
    method: { type: DataTypes.STRING, allowNull: true },
    notes: { type: DataTypes.TEXT, allowNull: true },
    createdBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
  },
  {
    sequelize,
    modelName: 'InvestmentEvent',
    tableName: 'InvestmentEvents',
    timestamps: true,
    indexes: [{ fields: ['investment_id', 'event_date'] }, { fields: ['fund_id', 'event_date'] }],
  }
);

export default InvestmentEvent;
