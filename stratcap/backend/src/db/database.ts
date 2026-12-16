import { Sequelize } from 'sequelize';
import { config } from '../config/config';
import { databaseEncryptionConfig } from '../utils/encryption';
import { LIFECYCLES } from '../models/lifecycles';
import { enforceLifecycles } from '../utils/stateMachine';

// Models will be imported after sequelize instance is created

// Merge encryption config with base config
const databaseConfig = {
  dialect: 'postgres' as const,
  host: config.database.host,
  port: config.database.port,
  database: config.database.name,
  username: config.database.user,
  password: config.database.password,
  logging: config.env === 'development' ? console.log : false,
  define: {
    timestamps: true,
    underscored: true,
  },
  pool: {
    max: parseInt(process.env.DB_POOL_MAX || '25'),
    min: parseInt(process.env.DB_POOL_MIN || '5'),
    acquire: parseInt(process.env.DB_POOL_ACQUIRE_TIMEOUT || '60000'),
    idle: parseInt(process.env.DB_POOL_IDLE_TIMEOUT || '30000'),
  },
  // SSL/TLS for production connections. DB_SSL=false turns it off for a local or Docker Postgres
  // without TLS; managed remote Postgres keeps TLS by default.
  ...(config.env === 'production' && process.env.DB_SSL !== 'false' && {
    dialectOptions: databaseEncryptionConfig.dialectOptions,
  }),
  // Query timeout - removed as incompatible with Sequelize Options type
  // Retry configuration
  retry: {
    max: 3,
  },
};

const sequelize = new Sequelize(databaseConfig);

// Every status change, however it is written, is checked against the model's table in models/lifecycles.ts.
enforceLifecycles(sequelize, LIFECYCLES);

export const connectDatabase = async (): Promise<void> => {
  try {
    console.log('🔌 Connecting to PostgreSQL database...');
    await sequelize.authenticate();
    console.log('✅ Database connection established successfully.');
    
    // Import and initialize all models
    console.log('🔧 Registering database models...');
    const models = await import('../models');
    console.log(`✅ ${Object.keys(models.default).length} models registered successfully`);
    
    if (config.env === 'development' && process.env.DB_AUTO_SYNC !== 'false') {
      // CRITICAL: Drop all tables first to eliminate UUID schema corruption
      console.log('🗑️  Dropping all existing tables to clear UUID corruption...');
      await sequelize.drop({ cascade: true });
      
      // Force recreation of tables with fresh INTEGER schema
      console.log('🔄 Syncing database schema with INTEGER models...');
      await sequelize.sync({ force: true, alter: false });
      console.log(`✅ Database synchronized: ${Object.keys(sequelize.models).length} tables created`);

      // Development sign-in account. The User model's beforeCreate hook bcrypt-hashes the password.
      await models.default.User.create({
        email: 'verify@example.com',
        password: 'verify-password-1',
        firstName: 'Verify',
        lastName: 'Admin',
        role: 'admin',
        isActive: true,
        mfaEnabled: false,
      });
      console.log('👤 Seeded development admin user verify@example.com');
      
      // Log created tables for verification
      const tableNames = Object.keys(sequelize.models);
      console.log(`📊 Created tables: ${tableNames.join(', ')}`);
    }
  } catch (error) {
    console.error('❌ Unable to connect to the database:', error);
    console.error('Full error:', error);
    process.exit(1);
  }
};

export default sequelize;