import { DataTypes, Model, Optional, Op, QueryTypes } from 'sequelize';
import sequelize from '../db/database';

export interface AuditLogAttributes {
  id: number;
  entityType: string;
  entityId: number;
  action: 'create' | 'update' | 'delete' | 'approve' | 'reject' | 'view' | 'export' | 'login' | 'logout' | 'access_denied';
  userId: number;
  userAgent?: string;
  ipAddress?: string;
  sessionId?: string;
  oldValues?: Record<string, any>;
  newValues?: Record<string, any>;
  changes?: string[];
  metadata?: Record<string, any>;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  complianceRelevant: boolean;
  description?: string;
  timestamp: Date;
  createdAt: Date;
  fundId?: number | null;
  /** Position in the tamper-evident hash chain; null for rows written before the chain started. */
  chainSeq?: string | number | null;
  prevHash?: string | null;
  hash?: string | null;
}

export interface AuditLogCreationAttributes extends Optional<AuditLogAttributes, 'id' | 'createdAt' | 'riskLevel' | 'complianceRelevant'> {}

class AuditLog extends Model<AuditLogAttributes, AuditLogCreationAttributes> implements AuditLogAttributes {
  public id!: number;
  public entityType!: string;
  public entityId!: number;
  public action!: 'create' | 'update' | 'delete' | 'approve' | 'reject' | 'view' | 'export' | 'login' | 'logout' | 'access_denied';
  public userId!: number;
  public userAgent?: string;
  public ipAddress?: string;
  public sessionId?: string;
  public oldValues?: Record<string, any>;
  public newValues?: Record<string, any>;
  public changes?: string[];
  public metadata?: Record<string, any>;
  public riskLevel!: 'low' | 'medium' | 'high' | 'critical';
  public complianceRelevant!: boolean;
  public description?: string;
  public timestamp!: Date;
  public createdAt!: Date;
  public fundId?: number | null;
  public chainSeq?: string | number | null;
  public prevHash?: string | null;
  public hash?: string | null;

  // Static methods for audit trail queries
  public static async getEntityAuditTrail(entityType: string, entityId: number, limit: number = 100): Promise<AuditLog[]> {
    return this.findAll({
      where: {
        entityType,
        entityId
      },
      order: [['timestamp', 'DESC']],
      limit,
      include: [{
        model: sequelize.models.User,
        as: 'user',
        attributes: ['id', 'email', 'firstName', 'lastName']
      }]
    });
  }

  public static async getUserActivityLog(userId: number, limit: number = 100): Promise<AuditLog[]> {
    return this.findAll({
      where: { userId },
      order: [['timestamp', 'DESC']],
      limit
    });
  }

  public static async getComplianceAuditLog(
    startDate: Date, 
    endDate: Date, 
    riskLevel?: string[]
  ): Promise<AuditLog[]> {
    const whereClause: any = {
      complianceRelevant: true,
      timestamp: {
        [Op.between]: [startDate, endDate]
      }
    };

    if (riskLevel && riskLevel.length > 0) {
      whereClause.riskLevel = {
        [Op.in]: riskLevel
      };
    }

    return this.findAll({
      where: whereClause,
      order: [['timestamp', 'DESC']],
      include: [{
        model: sequelize.models.User,
        as: 'user',
        attributes: ['id', 'email', 'firstName', 'lastName']
      }]
    });
  }

  public static async getSuspiciousActivity(threshold: Date = new Date(Date.now() - 24 * 60 * 60 * 1000)): Promise<any[]> {
    // Find users with unusual activity patterns
    const suspiciousPatterns = await sequelize.query(`
      SELECT 
        user_id,
        COUNT(*) as total_actions,
        COUNT(DISTINCT ip_address) as unique_ips,
        COUNT(CASE WHEN action = 'access_denied' THEN 1 END) as failed_access,
        COUNT(CASE WHEN risk_level = 'critical' THEN 1 END) as critical_actions,
        MIN(timestamp) as first_action,
        MAX(timestamp) as last_action
      FROM "AuditLogs"
      WHERE timestamp >= :threshold
      GROUP BY user_id
      HAVING 
        COUNT(*) > 100 OR 
        COUNT(DISTINCT ip_address) > 5 OR
        COUNT(CASE WHEN action = 'access_denied' THEN 1 END) > 10 OR
        COUNT(CASE WHEN risk_level = 'critical' THEN 1 END) > 5
      ORDER BY total_actions DESC
    `, {
      replacements: { threshold },
      type: QueryTypes.SELECT
    });

    return suspiciousPatterns;
  }

  /**
   * Append one row to the hash-chained audit trail (see services/governance/auditChain.ts).
   * Kept as the model-level entry point used by the audit middleware and older callers.
   */
  public static async createAuditEntry(
    entityType: string,
    entityId: number,
    action: string,
    userId: number,
    options: {
      userAgent?: string;
      ipAddress?: string;
      sessionId?: string;
      oldValues?: Record<string, any>;
      newValues?: Record<string, any>;
      metadata?: Record<string, any>;
      description?: string;
      fundId?: number | null;
    } = {}
  ): Promise<AuditLog> {
    const { appendAuditEntry } = await import('../services/governance/auditChain');
    return appendAuditEntry({ entityType, entityId, action: action as AuditLogAttributes['action'], userId, ...options });
  }

  // Associations
  public static associate(models: any) {
    AuditLog.belongsTo(models.User, {
      foreignKey: 'userId',
      as: 'user'
    });
  }
}

AuditLog.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    entityType: {
      type: DataTypes.STRING,
      allowNull: false,
      validate: {
        notEmpty: true,
        len: [1, 100],
      },
    },
    entityId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      validate: {
        min: 1,
      },
    },
    action: {
      type: DataTypes.ENUM('create', 'update', 'delete', 'approve', 'reject', 'view', 'export', 'login', 'logout', 'access_denied'),
      allowNull: false,
      validate: {
        isIn: [['create', 'update', 'delete', 'approve', 'reject', 'view', 'export', 'login', 'logout', 'access_denied']],
      },
    },
    userId: {
      type: DataTypes.INTEGER,
      allowNull: false,
      references: {
        model: 'Users',
        key: 'id',
      },
    },
    userAgent: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    ipAddress: {
      type: DataTypes.INET,
      allowNull: true,
    },
    sessionId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    oldValues: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    newValues: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
    changes: {
      type: DataTypes.ARRAY(DataTypes.STRING),
      allowNull: true,
      defaultValue: [],
    },
    metadata: {
      type: DataTypes.JSONB,
      allowNull: true,
      defaultValue: {},
    },
    riskLevel: {
      type: DataTypes.ENUM('low', 'medium', 'high', 'critical'),
      allowNull: false,
      defaultValue: 'low',
      validate: {
        isIn: [['low', 'medium', 'high', 'critical']],
      },
    },
    complianceRelevant: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    timestamp: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
    fundId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    chainSeq: {
      type: DataTypes.BIGINT,
      allowNull: true,
    },
    prevHash: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    hash: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'AuditLog',
    tableName: 'AuditLogs',
    timestamps: false, // We handle our own timestamp
    indexes: [
      {
        fields: ['entity_type', 'entity_id'],
      },
      {
        fields: ['user_id'],
      },
      {
        fields: ['action'],
      },
      {
        fields: ['timestamp'],
      },
      {
        fields: ['risk_level'],
      },
      {
        fields: ['compliance_relevant'],
      },
      {
        fields: ['ip_address'],
      },
      {
        fields: ['session_id'],
      },
      {
        name: 'audit_logs_fund_id',
        fields: ['fund_id'],
      },
      {
        name: 'audit_logs_chain_seq_uidx',
        unique: true,
        fields: ['chain_seq'],
      },
    ],
  }
);

export default AuditLog;