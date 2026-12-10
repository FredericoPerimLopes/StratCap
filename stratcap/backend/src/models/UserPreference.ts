import { Model, DataTypes, Optional } from 'sequelize';
import sequelize from '../db/database';

export interface UserPreferenceAttributes {
  id: string;
  userId: number;
  category: 'ui' | 'notification' | 'reporting' | 'workflow' | 'security' | 'display' | 'general';
  preferenceKey: string;
  preferenceValue: string;
  dataType: 'string' | 'number' | 'boolean' | 'json' | 'array';
  description?: string;
  isPublic: boolean;
  metadata?: Record<string, any>;
  createdAt?: Date;
  updatedAt?: Date;
}

interface UserPreferenceCreationAttributes extends Optional<UserPreferenceAttributes, 'id' | 'createdAt' | 'updatedAt'> {}

export class UserPreference extends Model<UserPreferenceAttributes, UserPreferenceCreationAttributes> implements UserPreferenceAttributes {
  public declare id: string;
  public declare userId: number;
  public declare category: 'ui' | 'notification' | 'reporting' | 'workflow' | 'security' | 'display' | 'general';
  public declare preferenceKey: string;
  public declare preferenceValue: string;
  public declare dataType: 'string' | 'number' | 'boolean' | 'json' | 'array';
  public declare description?: string;
  public declare isPublic: boolean;
  public declare metadata?: Record<string, any>;

  public declare readonly createdAt: Date;
  public declare readonly updatedAt: Date;

  // Associations
  public declare user?: any;

  /**
   * Get the parsed value based on data type
   */
  public getParsedValue(): any {
    try {
      switch (this.dataType) {
        case 'boolean':
          return this.preferenceValue.toLowerCase() === 'true';
        case 'number':
          return parseFloat(this.preferenceValue);
        case 'json':
          return JSON.parse(this.preferenceValue);
        case 'array':
          return JSON.parse(this.preferenceValue);
        case 'string':
        default:
          return this.preferenceValue;
      }
    } catch (error) {
      console.warn(`Failed to parse preference value for ${this.preferenceKey}:`, error);
      return this.preferenceValue;
    }
  }

  /**
   * Set value with automatic type conversion
   */
  public setParsedValue(value: any): void {
    switch (this.dataType) {
      case 'boolean':
        this.preferenceValue = Boolean(value).toString();
        break;
      case 'number':
        this.preferenceValue = Number(value).toString();
        break;
      case 'json':
      case 'array':
        this.preferenceValue = JSON.stringify(value);
        break;
      case 'string':
      default:
        this.preferenceValue = String(value);
        break;
    }
  }
}

UserPreference.init(
  {
    id: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      primaryKey: true,
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Users',
        key: 'id',
      },
    },
    category: {
      type: DataTypes.ENUM('ui', 'notification', 'reporting', 'workflow', 'security', 'display', 'general'),
      allowNull: false,
    },
    preferenceKey: {
      type: DataTypes.STRING(200),
      allowNull: false,
      validate: {
        notEmpty: true,
      },
    },
    preferenceValue: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    dataType: {
      type: DataTypes.ENUM('string', 'number', 'boolean', 'json', 'array'),
      allowNull: false,
      defaultValue: 'string',
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    isPublic: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    sequelize,
    tableName: 'UserPreferences',
    timestamps: true,
    indexes: [
      {
        fields: ['user_id', 'preference_key'],
        unique: true,
      },
      {
        fields: ['user_id'],
      },
      {
        fields: ['category'],
      },
      {
        fields: ['is_public'],
      },
    ],
  }
);

export default UserPreference;