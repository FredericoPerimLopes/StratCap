import { DataTypes, Model, Optional } from 'sequelize';
import sequelize from '../db/database';

export const FX_FEED_RUN_STATUSES = ['running', 'success', 'failed'] as const;
export type FXFeedRunStatus = typeof FX_FEED_RUN_STATUSES[number];
export type FXFeedRunTrigger = 'manual' | 'scheduler';

export interface FXFeedRunAttributes {
  id: number;
  provider: string;
  trigger: FXFeedRunTrigger;
  status: FXFeedRunStatus;
  rateDate?: string | null;
  fetchedCount: number;
  derivedCount: number;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  protectedCount: number;
  error?: string | null;
  details?: Record<string, any> | null;
  startedAt: Date;
  finishedAt?: Date | null;
  triggeredBy?: number | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export type FXFeedRunCreationAttributes = Optional<
  FXFeedRunAttributes,
  | 'id'
  | 'status'
  | 'rateDate'
  | 'fetchedCount'
  | 'derivedCount'
  | 'insertedCount'
  | 'updatedCount'
  | 'unchangedCount'
  | 'protectedCount'
  | 'error'
  | 'details'
  | 'startedAt'
  | 'finishedAt'
  | 'triggeredBy'
>;

class FXFeedRun extends Model<FXFeedRunAttributes, FXFeedRunCreationAttributes> implements FXFeedRunAttributes {
  public id!: number;
  public provider!: string;
  public trigger!: FXFeedRunTrigger;
  public status!: FXFeedRunStatus;
  public rateDate?: string | null;
  public fetchedCount!: number;
  public derivedCount!: number;
  public insertedCount!: number;
  public updatedCount!: number;
  public unchangedCount!: number;
  public protectedCount!: number;
  public error?: string | null;
  public details?: Record<string, any> | null;
  public startedAt!: Date;
  public finishedAt?: Date | null;
  public triggeredBy?: number | null;

  public readonly createdAt!: Date;
  public readonly updatedAt!: Date;

  public static associate(models: any) {
    FXFeedRun.belongsTo(models.User, { foreignKey: 'triggeredBy', as: 'triggeredByUser' });
  }
}

const count = () => ({ type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 });

FXFeedRun.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    provider: { type: DataTypes.STRING(30), allowNull: false },
    trigger: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'manual' },
    status: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 'running' },
    rateDate: { type: DataTypes.DATEONLY, allowNull: true },
    fetchedCount: count(),
    derivedCount: count(),
    insertedCount: count(),
    updatedCount: count(),
    unchangedCount: count(),
    protectedCount: count(),
    error: { type: DataTypes.TEXT, allowNull: true },
    details: { type: DataTypes.JSONB, allowNull: true },
    startedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    finishedAt: { type: DataTypes.DATE, allowNull: true },
    triggeredBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: { model: 'Users', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    },
  },
  {
    sequelize,
    modelName: 'FXFeedRun',
    tableName: 'FXFeedRuns',
    underscored: true,
    indexes: [
      { name: 'fx_feed_runs_provider_started_idx', fields: ['provider', 'started_at'] },
      { name: 'fx_feed_runs_status_idx', fields: ['status'] },
    ],
  }
);

export default FXFeedRun;
export { FXFeedRun };
