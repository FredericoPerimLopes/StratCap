// Suites that need a real Postgres: `npm run check:db` (from stratcap/) starts one and runs exactly
// these. Every other *.test.ts is a unit suite and runs with `npm test`, so a new test file is
// picked up without being listed anywhere.
const DB_SUITES = [
  'tests/auth.test.ts',
  'tests/fundFamily.test.ts',
  'tests/api.integration.test.ts',
  'tests/integration.test.ts',
  'src/tests/creditFacility.test.ts',
  'src/tests/dataAnalysis.test.ts',
  'src/tests/generalLedger.test.ts',
  'src/tests/globalEntity.test.ts',
  'tests/lifecycleEnforcement.test.ts',
  'tests/paymentLifecycle.property.test.ts',
];
const runDbSuites = process.env.RUN_DB_TESTS === 'true';
const asPathPattern = (file) => `<rootDir>/${file.replace(/\./g, '\\.')}$`;

module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/tests'],
  testMatch: runDbSuites ? DB_SUITES.map((file) => `<rootDir>/${file}`) : ['**/?(*.)+(spec|test).ts'],
  testPathIgnorePatterns: ['/node_modules/', ...(runDbSuites ? [] : DB_SUITES.map(asPathPattern))],
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/index.ts',
    '!src/db/migrations/**',
    '!src/db/seeders/**',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
};