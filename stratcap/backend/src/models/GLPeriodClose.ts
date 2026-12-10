import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../db/database';

/**
 * A month closed on a fund's books. While the row is `closed`, nothing can be posted to the
 * fund dated on or before `periodEnd`. Reopening keeps the row, so the history of who closed
 * and reopened the month stays.
 */
export interface GLPeriodCloseAttributes {
  id: number;
  fundId: number;
  /** Last day of the closed month, YYYY-MM-DD. */
  periodEnd: string;
  status: 'closed' | 'reopened';
  closedBy?: number | null;
  closedAt: Date;
  reopenedBy?: number | null;
  reopenedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

type GLPeriodCloseCreation = Optional<GLPeriodCloseAttributes, 'id' | 'status' | 'closedBy' | 'reopenedBy' | 'reopenedAt' | 'createdAt' | 'updatedAt'>;

export class GLPeriodClose extends Model<GLPeriodCloseAttributes, GLPeriodCloseCreation> implements GLPeriodCloseAttributes {
  public declare id: number;
  public declare fundId: number;
  public declare periodEnd: string;
  public declare status: 'closed' | 'reopened';
  public declare closedBy?: number | null;
  public declare closedAt: Date;
  public declare reopenedBy?: number | null;
  public declare reopenedAt?: Date | null;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;
}

GLPeriodClose.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    fundId: { type: DataTypes.INTEGER, allowNull: false, references: { model: 'Funds', key: 'id' } },
    periodEnd: { type: DataTypes.DATEONLY, allowNull: false },
    status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'closed' },
    closedBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
    closedAt: { type: DataTypes.DATE, allowNull: false },
    reopenedBy: { type: DataTypes.INTEGER, allowNull: true, references: { model: 'Users', key: 'id' } },
    reopenedAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    tableName: 'GLPeriodCloses',
    timestamps: true,
    indexes: [{ name: 'gl_period_closes_fund_period', fields: ['fund_id', 'period_end'], unique: true }],
  }
);

export default GLPeriodClose;
