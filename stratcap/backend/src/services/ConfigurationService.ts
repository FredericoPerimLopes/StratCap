import { Transaction, Op } from 'sequelize';
import sequelize from '../db/database';
import SystemConfiguration from '../models/SystemConfiguration';
import { UserPreference } from '../models/UserPreference';
import { WorkflowConfiguration, WorkflowAction } from '../models/WorkflowConfiguration';

export interface ConfigurationRequest {
  module: string;
  configKey: string;
  configValue: string;
  dataType?: 'string' | 'number' | 'boolean' | 'json' | 'array';
  category?: 'system' | 'feature' | 'integration' | 'security' | 'ui' | 'workflow';
  description?: string;
  isEncrypted?: boolean;
  isRequired?: boolean;
  isReadOnly?: boolean;
  validationRules?: Record<string, any>;
  defaultValue?: string;
  environmentOverride?: boolean;
  metadata?: Record<string, any>;
}

export interface UserPreferenceRequest {
  userId: number;
  category: 'ui' | 'notification' | 'reporting' | 'workflow' | 'security' | 'display' | 'general';
  preferenceKey: string;
  preferenceValue: any;
  dataType?: 'string' | 'number' | 'boolean' | 'json' | 'array';
  description?: string;
  isPublic?: boolean;
  metadata?: Record<string, any>;
}

export interface WorkflowConfigurationRequest {
  workflowName: string;
  workflowType: 'approval' | 'notification' | 'automation' | 'validation' | 'escalation';
  module: string;
  triggerEvent: string;
  conditions?: Record<string, any>;
  actions: WorkflowAction[];
  isActive?: boolean;
  priority?: number;
  fundId?: number;
  metadata?: Record<string, any>;
}

export interface ConfigurationSearchOptions {
  module?: string;
  category?: string;
  dataType?: string;
  isRequired?: boolean;
  isReadOnly?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface SystemSettingInput {
  configKey: string;
  configValue: any;
  category?: string;
  dataType?: 'string' | 'number' | 'boolean' | 'json' | 'array';
  description?: string;
  isPublic?: boolean;
}

export interface UserPreferenceInput {
  preferenceKey: string;
  preferenceValue: any;
  category?: string;
  dataType?: 'string' | 'number' | 'boolean' | 'json' | 'array';
  description?: string;
}

const SYSTEM_CATEGORIES: ReadonlyArray<SystemConfiguration['category']> = [
  'general', 'security', 'notification', 'integration', 'reporting', 'compliance', 'performance',
];
const PREFERENCE_CATEGORIES: ReadonlyArray<UserPreferenceRequest['category']> = [
  'ui', 'notification', 'reporting', 'workflow', 'security', 'display', 'general',
];

/** Settings seeded into an empty SystemConfigurations table (mirrors SystemConfiguration.initializeDefaults). */
const DEFAULT_SYSTEM_SETTINGS: Array<{
  category: SystemConfiguration['category'];
  key: string;
  value: string | number | boolean;
  dataType: SystemConfiguration['dataType'];
  description: string;
  isPublic: boolean;
  validationRules?: SystemConfiguration['validationRules'];
}> = [
  { category: 'general', key: 'app.name', value: 'StratCap', dataType: 'string', description: 'Application name', isPublic: true },
  { category: 'general', key: 'app.timezone', value: 'UTC', dataType: 'string', description: 'Default application timezone', isPublic: true },
  { category: 'general', key: 'app.baseCurrency', value: 'USD', dataType: 'string', description: 'Default reporting currency', isPublic: true },
  { category: 'security', key: 'jwt.expiration', value: '24h', dataType: 'string', description: 'JWT token expiration time', isPublic: false },
  { category: 'security', key: 'password.minLength', value: 8, dataType: 'number', description: 'Minimum password length', isPublic: true, validationRules: { min: 6, max: 128 } },
  { category: 'security', key: 'session.timeout', value: 1800, dataType: 'number', description: 'Session timeout in seconds', isPublic: false, validationRules: { min: 300, max: 86400 } },
  { category: 'notification', key: 'email.enabled', value: true, dataType: 'boolean', description: 'Enable email notifications', isPublic: false },
  { category: 'notification', key: 'notification.batchSize', value: 100, dataType: 'number', description: 'Notification processing batch size', isPublic: false, validationRules: { min: 10, max: 1000 } },
  { category: 'performance', key: 'cache.ttl', value: 3600, dataType: 'number', description: 'Default cache TTL in seconds', isPublic: false, validationRules: { min: 60, max: 86400 } },
  { category: 'performance', key: 'pagination.defaultLimit', value: 25, dataType: 'number', description: 'Default pagination limit', isPublic: true, validationRules: { min: 10, max: 1000 } },
  { category: 'compliance', key: 'audit.retentionDays', value: 2555, dataType: 'number', description: 'Audit log retention in days (7 years)', isPublic: false, validationRules: { min: 365, max: 3650 } },
];

/** Map a requested category onto the SystemConfiguration enum ('system' is an alias of 'general'). */
function normalizeSystemCategory(category?: string): SystemConfiguration['category'] | undefined {
  if (!category) return undefined;
  if (category === 'system') return 'general';
  if ((SYSTEM_CATEGORIES as readonly string[]).includes(category)) {
    return category as SystemConfiguration['category'];
  }
  throw new Error(`Unknown system setting category: ${category}`);
}

function normalizePreferenceCategory(category?: string): UserPreferenceRequest['category'] {
  if (!category) return 'general';
  if ((PREFERENCE_CATEGORIES as readonly string[]).includes(category)) {
    return category as UserPreferenceRequest['category'];
  }
  throw new Error(`Unknown preference category: ${category}`);
}

export class ConfigurationService {
  
  // Basic validation helper
  public static validateConfigValue(value: any, rules?: any): { valid: boolean; error?: string } {
    if (!rules) return { valid: true };
    
    if (rules.required && (value === null || value === undefined || value === '')) {
      return { valid: false, error: 'Value is required' };
    }
    
    if (rules.enum && !rules.enum.includes(value)) {
      return { valid: false, error: `Value must be one of: ${rules.enum.join(', ')}` };
    }
    
    return { valid: true };
  }

  /**
   * Create or update system configuration
   */
  async setSystemConfiguration(
    request: ConfigurationRequest,
    lastModifiedBy: number,
    transaction?: Transaction
  ): Promise<SystemConfiguration> {
    const t = transaction || await sequelize.transaction();

    try {
      // Check if configuration exists
      const existingConfig = await SystemConfiguration.findOne({
        where: {
          key: request.configKey,
        },
        transaction: t,
      });

      if (existingConfig) {
        // Check if this is a required config (assuming required configs shouldn't be changed easily)
        if (existingConfig.isRequired && !(request as any).forceUpdate) {
          throw new Error(`Configuration ${request.configKey} is read-only`);
        }

        // Update existing configuration
        await existingConfig.update({
          value: request.configValue,
          dataType: request.dataType || existingConfig.dataType,
          category: (request.category === 'system' ? 'general' : request.category) || existingConfig.category,
          description: request.description || existingConfig.description,
          isRequired: request.isRequired !== undefined ? request.isRequired : existingConfig.isRequired,
          validationRules: request.validationRules || existingConfig.validationRules,
          defaultValue: request.defaultValue || existingConfig.defaultValue,
          environment: (request as any).environment || existingConfig.environment,
          lastModifiedBy,
        } as any, { transaction: t });
        const updatedConfig = existingConfig;

        // Basic validation
        const validation = ConfigurationService.validateConfigValue(updatedConfig.value, updatedConfig.validationRules);
        if (!validation.valid) {
          throw new Error(`Configuration validation failed: ${validation.error}`);
        }

        if (!transaction) {
          await t.commit();
        }

        return updatedConfig;
      } else {
        // Create new configuration
        const newConfig = await SystemConfiguration.create({
          key: request.configKey,
          value: request.configValue,
          dataType: request.dataType || 'string',
          category: (request.category as any) || 'general',
          description: request.description,
          isRequired: request.isRequired || false,
          isPublic: (request as any).isPublic || false,
          validationRules: request.validationRules,
          defaultValue: request.defaultValue,
          environment: (request as any).environment || 'all',
          lastModifiedBy,
          version: 1,
        }, { transaction: t });

        // Basic validation
        const validation = ConfigurationService.validateConfigValue(newConfig.value, newConfig.validationRules);
        if (!validation.valid) {
          throw new Error(`Configuration validation failed: ${validation.error}`);
        }

        if (!transaction) {
          await t.commit();
        }

        return newConfig;
      }
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Get system configuration value
   */
  async getSystemConfiguration(module: string, configKey: string): Promise<any> {
    const config = await SystemConfiguration.findOne({
      where: { key: configKey },
    });

    if (!config) {
      throw new Error(`Configuration not found: ${module}.${configKey}`);
    }

    return config.value;
  }

  /**
   * Get all configurations for a module
   */
  async getModuleConfigurations(module: string): Promise<Record<string, any>> {
    const configs = await SystemConfiguration.findAll({
      where: { category: module as any },
      order: [['key', 'ASC']],
    });

    const result: Record<string, any> = {};
    configs.forEach((config: any) => {
      result[config.configKey] = config.getEffectiveValue();
    });

    return result;
  }

  /**
   * Search system configurations
   */
  async searchSystemConfigurations(options: ConfigurationSearchOptions): Promise<{
    configurations: SystemConfiguration[];
    totalCount: number;
  }> {
    const whereClause: any = {};

    if (options.module) {
      whereClause.module = options.module;
    }

    if (options.category) {
      whereClause.category = options.category;
    }

    if (options.dataType) {
      whereClause.dataType = options.dataType;
    }

    if (options.isRequired !== undefined) {
      whereClause.isRequired = options.isRequired;
    }

    if (options.isReadOnly !== undefined) {
      whereClause.isReadOnly = options.isReadOnly;
    }

    if (options.search) {
      whereClause[Op.or] = [
        { configKey: { [Op.iLike]: `%${options.search}%` } },
        { description: { [Op.iLike]: `%${options.search}%` } },
      ];
    }

    const { count, rows } = await SystemConfiguration.findAndCountAll({
      where: whereClause,
      order: [['module', 'ASC'], ['configKey', 'ASC']],
      limit: options.limit || 50,
      offset: options.offset || 0,
    });

    return {
      configurations: rows,
      totalCount: count,
    };
  }

  /**
   * Set user preference
   */
  async setUserPreference(
    request: UserPreferenceRequest,
    transaction?: Transaction
  ): Promise<UserPreference> {
    const t = transaction || await sequelize.transaction();

    try {
      // Check if preference exists
      const existingPreference = await UserPreference.findOne({
        where: {
          userId: request.userId,
          preferenceKey: request.preferenceKey,
        },
        transaction: t,
      });

      const preferenceData = {
        userId: request.userId,
        category: request.category,
        preferenceKey: request.preferenceKey,
        preferenceValue: this.serializePreferenceValue(request.preferenceValue, request.dataType),
        dataType: request.dataType || this.inferDataType(request.preferenceValue),
        description: request.description,
        isPublic: request.isPublic || false,
        metadata: request.metadata,
      };

      if (existingPreference) {
        await existingPreference.update(preferenceData, { transaction: t });
        if (!transaction) {
          await t.commit();
        }
        return existingPreference;
      } else {
        const newPreference = await UserPreference.create(preferenceData, { transaction: t });
        if (!transaction) {
          await t.commit();
        }
        return newPreference;
      }
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Get user preference
   */
  async getUserPreference(userId: number, preferenceKey: string): Promise<any> {
    const preference = await UserPreference.findOne({
      where: { userId, preferenceKey },
    });

    if (!preference) {
      return null;
    }

    return preference.getParsedValue();
  }

  /**
   * Get all user preferences
   */
  async getUserPreferences(userId: number, category?: string): Promise<Record<string, any>> {
    const whereClause: any = { userId };
    if (category) {
      whereClause.category = category;
    }

    const preferences = await UserPreference.findAll({
      where: whereClause,
      order: [['category', 'ASC'], ['preferenceKey', 'ASC']],
    });

    const result: Record<string, any> = {};
    preferences.forEach(pref => {
      result[pref.preferenceKey] = pref.getParsedValue();
    });

    return result;
  }

  /**
   * Delete user preference
   */
  async deleteUserPreference(
    userId: number,
    preferenceKey: string,
    transaction?: Transaction
  ): Promise<boolean> {
    const t = transaction || await sequelize.transaction();

    try {
      const deletedCount = await UserPreference.destroy({
        where: { userId, preferenceKey },
        transaction: t,
      });

      if (!transaction) {
        await t.commit();
      }

      return deletedCount > 0;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Create workflow configuration
   */
  async createWorkflowConfiguration(
    request: WorkflowConfigurationRequest,
    createdBy: number,
    transaction?: Transaction
  ): Promise<WorkflowConfiguration> {
    const t = transaction || await sequelize.transaction();

    try {
      // Check for duplicate workflow name
      const existingWorkflow = await WorkflowConfiguration.findOne({
        where: { workflowName: request.workflowName },
        transaction: t,
      });

      if (existingWorkflow) {
        throw new Error(`Workflow with name "${request.workflowName}" already exists`);
      }

      const workflow = await WorkflowConfiguration.create({
        workflowName: request.workflowName,
        workflowType: request.workflowType,
        module: request.module,
        triggerEvent: request.triggerEvent,
        conditions: request.conditions,
        actions: request.actions,
        isActive: request.isActive !== undefined ? request.isActive : true,
        priority: request.priority || 100,
        fundId: request.fundId,
        createdBy,
        lastModifiedBy: createdBy,
        metadata: request.metadata,
      }, { transaction: t });

      // Validate the workflow configuration
      const validation = workflow.validateConfiguration();
      if (!validation.isValid) {
        throw new Error(`Workflow validation failed: ${validation.errors.join(', ')}`);
      }

      if (!transaction) {
        await t.commit();
      }

      return workflow;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Update workflow configuration
   */
  async updateWorkflowConfiguration(
    workflowId: string,
    updates: Partial<WorkflowConfigurationRequest>,
    lastModifiedBy: number,
    transaction?: Transaction
  ): Promise<WorkflowConfiguration> {
    const t = transaction || await sequelize.transaction();

    try {
      const workflow = await WorkflowConfiguration.findByPk(workflowId, { transaction: t });

      if (!workflow) {
        throw new Error('Workflow configuration not found');
      }

      await workflow.update({
        ...updates,
        lastModifiedBy,
      }, { transaction: t });

      // Validate the updated workflow configuration
      const validation = workflow.validateConfiguration();
      if (!validation.isValid) {
        throw new Error(`Workflow validation failed: ${validation.errors.join(', ')}`);
      }

      if (!transaction) {
        await t.commit();
      }

      return workflow;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * Get workflows for a trigger event
   */
  async getWorkflowsForEvent(
    module: string,
    triggerEvent: string,
    fundId?: number
  ): Promise<WorkflowConfiguration[]> {
    const whereClause: any = {
      module,
      triggerEvent,
      isActive: true,
    };

    if (fundId) {
      whereClause[Op.or] = [
        { fundId },
        { fundId: null },
      ];
    }

    return await WorkflowConfiguration.findAll({
      where: whereClause,
      order: [['priority', 'ASC']],
    });
  }

  /**
   * Execute workflow actions
   */
  async executeWorkflow(
    workflowId: string,
    context: Record<string, any>
  ): Promise<{ success: boolean; results: any[]; errors: string[] }> {
    const workflow = await WorkflowConfiguration.findByPk(workflowId);

    if (!workflow) {
      throw new Error('Workflow configuration not found');
    }

    const actions = workflow.getExecutableActions(context);
    const results: any[] = [];
    const errors: string[] = [];

    for (const action of actions) {
      try {
        const result = await this.executeWorkflowAction(action, context);
        results.push({
          actionId: action.id,
          actionType: action.actionType,
          success: true,
          result,
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        errors.push(`Action ${action.id}: ${errorMessage}`);
        results.push({
          actionId: action.id,
          actionType: action.actionType,
          success: false,
          error: errorMessage,
        });

        // Stop execution if required action fails
        if (action.isRequired) {
          break;
        }
      }
    }

    return {
      success: errors.length === 0,
      results,
      errors,
    };
  }

  /**
   * Clone workflow configuration
   */
  async cloneWorkflowConfiguration(
    workflowId: string,
    newName: string,
    createdBy: number,
    transaction?: Transaction
  ): Promise<WorkflowConfiguration> {
    const t = transaction || await sequelize.transaction();

    try {
      const originalWorkflow = await WorkflowConfiguration.findByPk(workflowId, { transaction: t });

      if (!originalWorkflow) {
        throw new Error('Original workflow configuration not found');
      }

      const clonedData = originalWorkflow.cloneWorkflow(newName, createdBy);
      const clonedWorkflow = await WorkflowConfiguration.create(clonedData as any, { transaction: t });

      if (!transaction) {
        await t.commit();
      }

      return clonedWorkflow;
    } catch (error) {
      if (!transaction) {
        await t.rollback();
      }
      throw error;
    }
  }

  /**
   * REST API helpers
   */

  /** List persisted system settings, seeding the defaults first when the table is empty. */
  async listSystemSettings(seededBy: number, category?: string): Promise<SystemConfiguration[]> {
    await this.seedDefaultSystemSettings(seededBy);
    return SystemConfiguration.findAll({
      where: category ? { category: category as SystemConfiguration['category'] } : {},
      order: [['category', 'ASC'], ['key', 'ASC']],
    });
  }

  /**
   * Insert the default system settings when no settings exist yet, attributed to `seededBy`
   * (SystemConfiguration.initializeDefaults hard-codes user 1, which may not exist).
   * Returns how many rows were seeded.
   */
  async seedDefaultSystemSettings(seededBy: number): Promise<number> {
    const existing = await SystemConfiguration.count();
    if (existing > 0) {
      return 0;
    }
    const rows = DEFAULT_SYSTEM_SETTINGS.map((setting) => ({
      ...setting,
      environment: 'all' as const,
      isRequired: true,
      lastModifiedBy: seededBy,
      version: 1,
    }));
    await SystemConfiguration.bulkCreate(rows, { ignoreDuplicates: true });
    return rows.length;
  }

  /**
   * Create or update one system setting by key. The value is checked against the setting's
   * data type and validation rules; updates bump the version.
   */
  async upsertSystemSetting(
    input: SystemSettingInput,
    modifiedBy: number,
    transaction?: Transaction
  ): Promise<SystemConfiguration> {
    const key = typeof input.configKey === 'string' ? input.configKey.trim() : '';
    if (!key) {
      throw new Error('configKey is required');
    }
    if (input.configValue === undefined) {
      throw new Error(`configValue is required for ${key}`);
    }

    const category = normalizeSystemCategory(input.category);
    const existing = await SystemConfiguration.findOne({ where: { key }, transaction });

    if (existing) {
      if (input.dataType) {
        existing.dataType = input.dataType;
      }
      const validation = existing.validateValue(input.configValue);
      if (!validation.valid) {
        throw new Error(`Invalid value for ${key}: ${validation.error}`);
      }
      existing.value = input.configValue;
      if (category) existing.category = category;
      if (input.description !== undefined) existing.description = input.description;
      if (input.isPublic !== undefined) existing.isPublic = input.isPublic;
      existing.lastModifiedBy = modifiedBy;
      existing.version = (existing.version || 1) + 1;
      await existing.save({ transaction });
      return existing;
    }

    const created = SystemConfiguration.build({
      key,
      value: input.configValue,
      dataType: input.dataType || this.inferDataType(input.configValue),
      category: category || 'general',
      description: input.description,
      isPublic: input.isPublic ?? false,
      isRequired: false,
      environment: 'all',
      lastModifiedBy: modifiedBy,
      version: 1,
    });
    const validation = created.validateValue(input.configValue);
    if (!validation.valid) {
      throw new Error(`Invalid value for ${key}: ${validation.error}`);
    }
    await created.save({ transaction });
    return created;
  }

  /** Upsert several system settings atomically. */
  async upsertSystemSettings(inputs: SystemSettingInput[], modifiedBy: number): Promise<SystemConfiguration[]> {
    return sequelize.transaction(async (transaction) => {
      const saved: SystemConfiguration[] = [];
      for (const input of inputs) {
        saved.push(await this.upsertSystemSetting(input, modifiedBy, transaction));
      }
      return saved;
    });
  }

  /** List a user's stored preference rows. */
  async listUserPreferences(userId: number): Promise<UserPreference[]> {
    return UserPreference.findAll({
      where: { userId },
      order: [['category', 'ASC'], ['preferenceKey', 'ASC']],
    });
  }

  /** Upsert several preferences for one user atomically. */
  async upsertUserPreferences(userId: number, inputs: UserPreferenceInput[]): Promise<UserPreference[]> {
    return sequelize.transaction(async (transaction) => {
      const saved: UserPreference[] = [];
      for (const input of inputs) {
        const preferenceKey = typeof input.preferenceKey === 'string' ? input.preferenceKey.trim() : '';
        if (!preferenceKey) {
          throw new Error('preferenceKey is required');
        }
        if (input.preferenceValue === undefined) {
          throw new Error(`preferenceValue is required for ${preferenceKey}`);
        }
        saved.push(
          await this.setUserPreference(
            {
              userId,
              preferenceKey,
              preferenceValue: input.preferenceValue,
              category: normalizePreferenceCategory(input.category),
              dataType: input.dataType,
              description: input.description,
            },
            transaction
          )
        );
      }
      return saved;
    });
  }

  /** List workflow configurations, optionally filtered by module, fund or active flag. */
  async listWorkflowConfigurations(filters: { module?: string; fundId?: number; isActive?: boolean } = {}): Promise<WorkflowConfiguration[]> {
    const where: Record<string, unknown> = {};
    if (filters.module) where.module = filters.module;
    if (filters.fundId !== undefined) where.fundId = filters.fundId;
    if (filters.isActive !== undefined) where.isActive = filters.isActive;
    return WorkflowConfiguration.findAll({ where, order: [['priority', 'ASC'], ['workflowName', 'ASC']] });
  }

  /**
   * Private helper methods
   */

  private serializePreferenceValue(value: any, dataType?: string): string {
    const type = dataType || this.inferDataType(value);
    
    switch (type) {
      case 'boolean':
        return Boolean(value).toString();
      case 'number':
        return Number(value).toString();
      case 'json':
      case 'array':
        return JSON.stringify(value);
      case 'string':
      default:
        return String(value);
    }
  }

  private inferDataType(value: any): 'string' | 'number' | 'boolean' | 'json' | 'array' {
    if (typeof value === 'boolean') {
      return 'boolean';
    }
    if (typeof value === 'number') {
      return 'number';
    }
    if (Array.isArray(value)) {
      return 'array';
    }
    if (typeof value === 'object' && value !== null) {
      return 'json';
    }
    return 'string';
  }

  private async executeWorkflowAction(action: WorkflowAction, context: Record<string, any>): Promise<any> {
    switch (action.actionType) {
      case 'notify':
        return this.executeNotifyAction(action, context);
      case 'email':
        return this.executeEmailAction(action, context);
      case 'webhook':
        return this.executeWebhookAction(action, context);
      case 'delay':
        return this.executeDelayAction(action, context);
      case 'validate':
        return this.executeValidateAction(action, context);
      case 'transform':
        return this.executeTransformAction(action, context);
      default:
        throw new Error(`Unknown action type: ${action.actionType}`);
    }
  }

  private async executeNotifyAction(action: WorkflowAction, context: Record<string, any>): Promise<any> {
    // Implementation would send notification via internal notification system
    console.log('Notification:', action.actionConfig.message, context);
    return { notified: true, recipients: action.actionConfig.recipients };
  }

  private async executeEmailAction(action: WorkflowAction, context: Record<string, any>): Promise<any> {
    // Implementation would send email via email service
    console.log('Email:', action.actionConfig.template, context);
    return { emailSent: true, recipients: action.actionConfig.recipients };
  }

  private async executeWebhookAction(action: WorkflowAction, context: Record<string, any>): Promise<any> {
    // Implementation would call external webhook
    console.log('Webhook:', action.actionConfig.url, context);
    return { webhookCalled: true, url: action.actionConfig.url };
  }

  private async executeDelayAction(action: WorkflowAction, _context: Record<string, any>): Promise<any> {
    const delayMs = action.actionConfig.delayMs || 1000;
    await new Promise(resolve => setTimeout(resolve, delayMs));
    return { delayed: true, duration: delayMs };
  }

  private async executeValidateAction(action: WorkflowAction, _context: Record<string, any>): Promise<any> {
    // Implementation would perform validation based on rules
    const rules = action.actionConfig.rules || [];
    const results = rules.map((rule: any) => ({
      rule: rule.name,
      passed: true, // Simplified validation
    }));
    return { validated: true, results };
  }

  private async executeTransformAction(action: WorkflowAction, _context: Record<string, any>): Promise<any> {
    // Implementation would transform data based on transformation rules
    const transformations = action.actionConfig.transformations || [];
    const transformedData = { ..._context };
    
    transformations.forEach((transform: any) => {
      // Apply transformation logic
      transformedData[transform.field] = transform.value;
    });

    return { transformed: true, data: transformedData };
  }
}

export const configurationService = new ConfigurationService();
export default ConfigurationService;
