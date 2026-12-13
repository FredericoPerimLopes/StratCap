require('dotenv').config();

/**
 * sequelize-cli configuration (see .sequelizerc).
 *
 * Connection: DATABASE_URL wins when set (`use_env_variable`); otherwise DB_HOST, DB_PORT, DB_NAME,
 * DB_USER and DB_PASSWORD are used.
 *
 * SSL: production uses TLS unless DB_SSL=false (for a local or Docker Postgres without TLS);
 * development and test use TLS only when DB_SSL=true. Certificates are verified only when
 * DB_SSL_REJECT_UNAUTHORIZED=true.
 */
const sslDialectOptions = () => ({
  ssl: {
    require: true,
    rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true',
  },
});

const sslEnabled = (env) =>
  env === 'production' ? process.env.DB_SSL !== 'false' : process.env.DB_SSL === 'true';

const buildConfig = (env, defaults) => {
  const base = {
    dialect: 'postgres',
    logging: defaults.logging,
    define: {
      timestamps: true,
      underscored: true,
    },
    ...(defaults.pool && { pool: defaults.pool }),
    ...(sslEnabled(env) && { dialectOptions: sslDialectOptions() }),
  };

  if (process.env.DATABASE_URL) {
    return { ...base, use_env_variable: 'DATABASE_URL' };
  }

  return {
    ...base,
    username: process.env.DB_USER || defaults.username,
    password: process.env.DB_PASSWORD || defaults.password,
    database: process.env.DB_NAME || defaults.database,
    host: process.env.DB_HOST || defaults.host,
    port: parseInt(process.env.DB_PORT || String(defaults.port), 10),
  };
};

module.exports = {
  development: buildConfig('development', {
    username: 'stratcap_user',
    password: 'password',
    database: 'stratcap_dev',
    host: 'localhost',
    port: 5432,
    logging: console.log,
  }),
  test: buildConfig('test', {
    username: 'stratcap_user',
    password: 'password',
    database: 'stratcap_test',
    host: 'localhost',
    port: 5432,
    logging: false,
  }),
  production: buildConfig('production', {
    username: undefined,
    password: undefined,
    database: undefined,
    host: undefined,
    port: 5432,
    logging: false,
    pool: {
      max: 5,
      min: 0,
      acquire: 30000,
      idle: 10000,
    },
  }),
};
