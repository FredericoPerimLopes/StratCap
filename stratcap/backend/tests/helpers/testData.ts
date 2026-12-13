import { CreationAttributes } from 'sequelize';
import { User, FundFamily, Fund, InvestorEntity, InvestorClass, Commitment } from '../../src/models';

/** Shared factories for the database-backed suites (run with RUN_DB_TESTS=true). */

export const TEST_USER_PASSWORD = 'TestPassword123!';

let sequence = 0;
const nextSuffix = (): string => `${Date.now().toString(36)}${(++sequence).toString(36)}`.toUpperCase();

export const createTestUser = async (overrides: Partial<CreationAttributes<User>> = {}) =>
  User.create({
    email: `test-${nextSuffix().toLowerCase()}@example.com`,
    password: TEST_USER_PASSWORD,
    firstName: 'Test',
    lastName: 'User',
    role: 'admin',
    ...overrides,
  });

export const createTestFundFamily = async (overrides: Partial<CreationAttributes<FundFamily>> = {}) =>
  FundFamily.create({
    name: 'Test Fund Family',
    code: `FF${nextSuffix()}`,
    managementCompany: 'Test Management LLC',
    primaryCurrency: 'USD',
    fiscalYearEnd: '12-31',
    ...overrides,
  });

export const createTestFund = async (
  fundFamilyId: number,
  overrides: Partial<CreationAttributes<Fund>> = {}
) =>
  Fund.create({
    fundFamilyId,
    name: 'Test Fund I',
    code: `TF${nextSuffix()}`,
    type: 'master',
    vintage: 2024,
    targetSize: '100000000.00',
    managementFeeRate: '0.02',
    carriedInterestRate: '0.20',
    preferredReturnRate: '0.08',
    currency: 'USD',
    status: 'fundraising',
    ...overrides,
  });

export const createTestInvestor = async (overrides: Partial<CreationAttributes<InvestorEntity>> = {}) =>
  InvestorEntity.create({
    name: 'Test Investor',
    legalName: 'Test Investor LLC',
    type: 'institution',
    domicile: 'US',
    accreditedInvestor: true,
    qualifiedPurchaser: true,
    ...overrides,
  });

/** Commitment factory: attaches the fund's default investor class, creating one when missing. */
export const createTestCommitment = async (
  values: Omit<CreationAttributes<Commitment>, 'investorClassId'> & { investorClassId?: number }
) => {
  let investorClassId = values.investorClassId;
  if (!investorClassId) {
    const [investorClass] = await InvestorClass.findOrCreate({
      where: { fundId: values.fundId, isDefault: true },
      defaults: {
        fundId: values.fundId,
        name: 'Class A (Default)',
        code: 'CLASS_A',
        managementFeeRate: '0.02',
        carriedInterestRate: '0.20',
        preferredReturnRate: '0.08',
        isDefault: true,
        priority: 0,
      },
    });
    investorClassId = investorClass.id;
  }
  return Commitment.create({ ...values, investorClassId });
};
