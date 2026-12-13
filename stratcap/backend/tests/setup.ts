// Set test environment
process.env.NODE_ENV = 'test';
process.env.DB_NAME = process.env.DB_NAME || 'stratcap_test';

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
