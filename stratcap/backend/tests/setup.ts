// Set test environment before any app/config module loads
process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.DB_NAME || 'stratcap_test';
process.env.RATE_LIMIT_MAX_REQUESTS = process.env.RATE_LIMIT_MAX_REQUESTS || '10000';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars';
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-jwt-refresh-secret-at-least-32-chars';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret-key-at-least-32-chars';

// Increase timeout for database operations
jest.setTimeout(30000);

// Mock external services in test environment
jest.mock('nodemailer', () => ({
  createTransport: jest.fn(() => ({
    sendMail: jest.fn(() => Promise.resolve({ messageId: 'test-id' })),
  })),
}));

// Only suites that really need Postgres opt in via RUN_DB_TESTS=true.
// Pure/mocked unit suites must never open a database connection.
const runDbTests = process.env.RUN_DB_TESTS === 'true';

if (runDbTests) {
  // The sync below drops every table, so it only ever runs against a database named for tests.
  const database = process.env.DB_NAME || '';
  if (!database.endsWith('_test')) {
    throw new Error(
      `The database suites empty the database they run on, and "${database}" is not named *_test. ` +
        'Run them with `npm run check:db` from stratcap/, which starts its own database.',
    );
  }

  beforeAll(async () => {
    const { sequelize } = require('../src/models');
    await sequelize.sync({ force: true });
  });

  afterAll(async () => {
    const { sequelize } = require('../src/models');
    await sequelize.close();
  });
}

afterEach(() => {
  // Clear all mocks after each test
  jest.clearAllMocks();
});
