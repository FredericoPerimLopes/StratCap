import { DataTypes, Model, Op, Optional } from 'sequelize';
import sequelize from '../db/database';

interface NotificationTemplateAttributes {
  id: number;
  /** The fund this template is for. Empty means it is the default for every fund without its own. */
  fundId?: number | null;
  name: string;
  type: 'capital_call' | 'distribution' | 'notice' | 'reminder' | 'confirmation';
  subject: string;
  bodyTemplate: string;
  variables: Record<string, any>;
  defaultRecipients?: Record<string, any>;
  settings?: Record<string, any>;
  isActive: boolean;
  createdBy: number;
  lastModifiedBy?: number;
  version: number;
  notes?: string;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface NotificationTemplateCreationAttributes extends Optional<NotificationTemplateAttributes, 'id' | 'isActive' | 'version' | 'createdAt' | 'updatedAt'> {}

class NotificationTemplate extends Model<NotificationTemplateAttributes, NotificationTemplateCreationAttributes> implements NotificationTemplateAttributes {
  public declare id: number;
  public declare fundId?: number | null;
  public declare name: string;
  public declare type: 'capital_call' | 'distribution' | 'notice' | 'reminder' | 'confirmation';
  public declare subject: string;
  public declare bodyTemplate: string;
  public declare variables: Record<string, any>;
  public declare defaultRecipients?: Record<string, any>;
  public declare settings?: Record<string, any>;
  public declare isActive: boolean;
  public declare createdBy: number;
  public declare lastModifiedBy?: number;
  public declare version: number;
  public declare notes?: string;
  public declare metadata?: Record<string, any>;
  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  static associate(models: any) {
    NotificationTemplate.belongsTo(models.User, {
      foreignKey: 'createdBy',
      as: 'creator',
    });
    NotificationTemplate.belongsTo(models.User, {
      foreignKey: 'lastModifiedBy',
      as: 'lastModifier',
    });
    NotificationTemplate.belongsTo(models.Fund, { foreignKey: 'fundId', as: 'fund', onDelete: 'CASCADE' });
  }
}

NotificationTemplate.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'Funds',
        key: 'id',
      },
      onDelete: 'CASCADE',
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    type: {
      type: DataTypes.ENUM('capital_call', 'distribution', 'notice', 'reminder', 'confirmation'),
      allowNull: false,
    },
    subject: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    bodyTemplate: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    variables: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: {},
    },
    defaultRecipients: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    settings: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    isActive: {
      type: DataTypes.BOOLEAN,
      defaultValue: true,
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Users',
        key: 'id',
      },
    },
    lastModifiedBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
      references: {
        model: 'Users',
        key: 'id',
      },
    },
    version: {
      type: DataTypes.INTEGER,
      defaultValue: 1,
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
    modelName: 'NotificationTemplate',
    tableName: 'NotificationTemplates',
    indexes: [
      {
        fields: ['type'],
      },
      {
        fields: ['is_active'],
      },
      // One template of each type per fund, and one default of each type.
      {
        unique: true,
        name: 'notification_templates_fund_type',
        fields: ['fund_id', 'type'],
        where: { fund_id: { [Op.ne]: null } },
      },
      {
        unique: true,
        name: 'notification_templates_default_type',
        fields: ['type'],
        where: { fund_id: null },
      },
    ],
  }
);

export default NotificationTemplate;
export { NotificationTemplate };