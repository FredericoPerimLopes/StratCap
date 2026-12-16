import request from 'supertest';
import app from '../src/app';
import { sequelize } from '../src/models';
import {
  createTestCommitment,
  createTestFund,
  createTestFundFamily,
  createTestInvestor,
  createTestUser,
  TEST_USER_PASSWORD,
} from './helpers/testData';

describe('Integration Tests', () => {
  let authToken: string;

  beforeAll(async () => {
    await sequelize.query(
      'TRUNCATE TABLE "AuditLogs", "DistributionAllocations", "DistributionEvents", "WaterfallTiers", "TierAudits", "WaterfallCalculations", "CapitalAllocations", "CapitalActivities", "Transactions", "FeeCharges", "FeeCalculations", "Commitments", "InvestorClasses", "InvestorEntities", "Funds", "FundFamilies", "Users" RESTART IDENTITY CASCADE'
    );
    const adminUser = await createTestUser({
      email: 'int-admin@example.com',
      role: 'admin',
      isActive: true,
    });
    const loginResponse = await request(app)
      .post('/api/auth/login')
      .send({ email: adminUser.email, password: TEST_USER_PASSWORD })
      .expect(200);
    authToken = loginResponse.body.data.token;
  });

  beforeEach(async () => {
    await sequelize.query(
      'DELETE FROM "AuditLogs"; DELETE FROM "JournalEntryLineItems"; DELETE FROM "JournalEntries"; DELETE FROM "DistributionAllocations"; DELETE FROM "DistributionEvents"; DELETE FROM "WaterfallTiers"; DELETE FROM "TierAudits"; DELETE FROM "WaterfallCalculations"; DELETE FROM "CapitalAllocations"; DELETE FROM "CapitalActivities"; DELETE FROM "Transactions"; DELETE FROM "FeeCharges"; DELETE FROM "FeeCalculations"; DELETE FROM "Commitments"; DELETE FROM "InvestorClasses"; DELETE FROM "InvestorEntities"; DELETE FROM "Funds"; DELETE FROM "FundFamilies";'
    );
  });

  describe('Fund Management Workflow', () => {
    it('should complete full fund lifecycle', async () => {
      // 1. Create Fund Family
      const fundFamilyResponse = await request(app)
        .post('/api/fund-families')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Test Capital Partners',
          code: 'TCP',
          description: 'A test private equity firm',
          managementCompany: 'Test Capital Management LLC',
          primaryCurrency: 'USD',
          fiscalYearEnd: '12-31',
        })
        .expect(201);

      const testFundFamily = fundFamilyResponse.body.data;
      expect(testFundFamily.name).toBe('Test Capital Partners');

      // 2. Create Fund (auto-creates default Class A InvestorClass)
      const fundResponse = await request(app)
        .post('/api/funds')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Test Fund I',
          code: 'TFI-1',
          fundFamilyId: testFundFamily.id,
          type: 'master',
          targetSize: '100000000',
          managementFeeRate: '0.02',
          carriedInterestRate: '0.20',
          preferredReturnRate: '0.08',
          vintage: 2024,
          currency: 'USD',
          status: 'investing',
        })
        .expect(201);

      const testFund = fundResponse.body.data;
      expect(testFund.name).toBe('Test Fund I');
      expect(testFund.targetSize).toBe('100000000.00');
      const defaultClassId = testFund.investorClasses[0].id;

      // 3. Create Investor
      const investorResponse = await request(app)
        .post('/api/investors')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Pension Fund XYZ',
          legalName: 'Pension Fund XYZ Trust',
          type: 'institution',
          entityType: 'pension_fund',
          domicile: 'US',
          primaryEmail: 'contact@pensionfund.com',
          primaryPhone: '+1-555-0123',
        })
        .expect(201);

      const testInvestor = investorResponse.body.data;
      expect(testInvestor.name).toBe('Pension Fund XYZ');

      // 4. Create Commitment
      const commitmentResponse = await request(app)
        .post('/api/commitments')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          fundId: testFund.id,
          investorEntityId: testInvestor.id,
          investorClassId: defaultClassId,
          commitmentAmount: '10000000',
          commitmentDate: '2024-01-01',
        })
        .expect(201);

      const testCommitment = commitmentResponse.body.data;
      expect(testCommitment.commitmentAmount).toBe('10000000.00');

      // 5. Create Capital Call
      const capitalCallResponse = await request(app)
        .post('/api/capital-activities/capital-calls')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          fundId: testFund.id,
          eventNumber: 'CC-001',
          eventDate: '2024-03-01',
          dueDate: '2024-03-15',
          description: 'Initial investment funding',
          totalAmount: '5000000',
          allocationMethod: 'pro_rata',
        })
        .expect(201);

      const capitalCall = capitalCallResponse.body.data.capitalActivity;
      expect(capitalCall.totalAmount).toBe('5000000.00');

      // 6. Approve Capital Call
      await request(app)
        .put(`/api/capital-activities/${capitalCall.id}/approve`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      // 7. Mark allocation paid so waterfall pref & return math see funded cash
      const allocId = capitalCallResponse.body.data.allocations[0].id;
      await request(app)
        .put(`/api/capital-allocations/${allocId}/payment`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ paidAmount: '5000000.00', paidDate: '2024-03-15' })
        .expect(200);

      // 8. Calculate Waterfall
      const waterfallResponse = await request(app)
        .post('/api/waterfall/calculate')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          fundId: testFund.id,
          distributionAmount: '6000000',
          distributionDate: '2024-12-01',
          calculationType: 'distribution',
        })
        .expect(201);

      const waterfall = waterfallResponse.body.data;
      expect(parseFloat(waterfall.summary.totalDistributed)).toBeCloseTo(6000000, 2);
      expect(waterfall.tiers.length).toBeGreaterThan(0);

      // 9. Get Fund Performance Report
      const performanceResponse = await request(app)
        .get(`/api/reports/fund/${testFund.id}/performance`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(performanceResponse.body.success).toBe(true);
      expect(performanceResponse.body.data).toHaveProperty('fundMetrics');
    });
  });

  describe('Fee Management Workflow', () => {
    let testFund: any;

    beforeEach(async () => {
      const testFundFamily = await createTestFundFamily({
        name: 'Fee Test Fund Family',
        description: 'Test fund family for fee calculations',
      });

      testFund = await createTestFund(testFundFamily.id, {
        name: 'Fee Test Fund',
        type: 'master',
        targetSize: '100000000.00',
        managementFeeRate: '0.02',
        carriedInterestRate: '0.20',
        preferredReturnRate: '0.08',
        vintage: 2024,
        status: 'investing',
      });
    });

    it('should calculate management fees correctly', async () => {
      const response = await request(app)
        .post(`/api/fees/funds/${testFund.id}/management-fees/calculate`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          periodStartDate: '2024-01-01',
          periodEndDate: '2024-03-31',
          basisType: 'nav',
          customBasisAmount: '50000000',
        })
        .expect(200);

      const feeData = response.body.data;
      expect(feeData.calculation.feeType).toBe('management');
      expect(parseFloat(feeData.grossFeeAmount)).toBeGreaterThan(0);

      // Q1 2024 (91 days) in a 366-day leap year at 2% of $50M ~ $248,633
      const actualFee = parseFloat(feeData.grossFeeAmount);
      expect(actualFee).toBeGreaterThan(240000);
      expect(actualFee).toBeLessThan(260000);
    });

    it('should post calculated management fees', async () => {
      const feeResponse = await request(app)
        .post(`/api/fees/funds/${testFund.id}/management-fees/calculate`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          periodStartDate: '2024-01-01',
          periodEndDate: '2024-03-31',
          basisType: 'nav',
          customBasisAmount: '50000000',
        })
        .expect(200);

      const calculationId = feeResponse.body.data.calculationId;

      const postResponse = await request(app)
        .post(`/api/fees/calculations/${calculationId}/post`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(postResponse.body.success).toBe(true);
    });
  });

  describe('Investor Portfolio Management', () => {
    let testInvestor: any;

    beforeEach(async () => {
      testInvestor = await createTestInvestor({
        name: 'Multi Fund Investor',
        entityType: 'pension_fund',
        primaryEmail: 'multi@investor.com',
      });

      const testFundFamily = await createTestFundFamily({
        name: 'Multi Fund Family',
        description: 'Test fund family with multiple funds',
      });

      const fund1 = await createTestFund(testFundFamily.id, {
        name: 'Fund I',
        type: 'master',
        targetSize: '100000000.00',
        managementFeeRate: '0.02',
        carriedInterestRate: '0.20',
        preferredReturnRate: '0.08',
        vintage: 2020,
        status: 'investing',
      });

      const fund2 = await createTestFund(testFundFamily.id, {
        name: 'Fund II',
        type: 'master',
        targetSize: '150000000.00',
        managementFeeRate: '0.02',
        carriedInterestRate: '0.20',
        preferredReturnRate: '0.08',
        vintage: 2022,
        status: 'investing',
      });

      await createTestCommitment({
        investorEntityId: testInvestor.id,
        fundId: fund1.id,
        commitmentAmount: '5000000.00',
        capitalCalled: '4000000.00',
        capitalReturned: '3500000.00',
        unfundedCommitment: '1000000.00',
        commitmentDate: new Date('2020-06-01'),
        status: 'active',
      });

      await createTestCommitment({
        investorEntityId: testInvestor.id,
        fundId: fund2.id,
        commitmentAmount: '3000000.00',
        capitalCalled: '1500000.00',
        capitalReturned: '500000.00',
        unfundedCommitment: '1500000.00',
        commitmentDate: new Date('2022-03-01'),
        status: 'active',
      });
    });

    it('should get investor portfolio summary', async () => {
      const response = await request(app)
        .get(`/api/investors/${testInvestor.id}/portfolio`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      const portfolio = response.body.data;
      expect(portfolio.commitments.length).toBe(2);
      expect(portfolio.portfolioMetrics.totalCommitments).toBe('8000000');
      expect(portfolio.portfolioMetrics.totalCalled).toBe('5500000');
      expect(portfolio.portfolioMetrics.totalReturned).toBe('4000000');
    });
  });

  describe('Reporting and Analytics', () => {
    let testFund: any;

    beforeEach(async () => {
      const testFundFamily = await createTestFundFamily({
        name: 'Analytics Test Family',
        description: 'Test fund family for analytics',
      });

      testFund = await createTestFund(testFundFamily.id, {
        name: 'Analytics Test Fund',
        type: 'master',
        targetSize: '100000000.00',
        managementFeeRate: '0.02',
        carriedInterestRate: '0.20',
        preferredReturnRate: '0.08',
        vintage: 2023,
        status: 'investing',
      });

      const testInvestor = await createTestInvestor({
        name: 'Analytics Investor',
        entityType: 'pension_fund',
        primaryEmail: 'analytics@investor.com',
      });

      await createTestCommitment({
        investorEntityId: testInvestor.id,
        fundId: testFund.id,
        commitmentAmount: '10000000.00',
        capitalCalled: '7000000.00',
        capitalReturned: '5000000.00',
        unfundedCommitment: '3000000.00',
        commitmentDate: new Date('2023-03-01'),
        status: 'active',
      });
    });

    it('should return fund metrics and performance report', async () => {
      const metricsResponse = await request(app)
        .get(`/api/funds/${testFund.id}/metrics`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(metricsResponse.body.data).toHaveProperty('totalCommitments');
      expect(metricsResponse.body.data).toHaveProperty('callRate');

      const reportResponse = await request(app)
        .get(`/api/reports/fund/${testFund.id}/performance`)
        .set('Authorization', `Bearer ${authToken}`)
        .query({ startDate: '2023-01-01', endDate: '2024-12-31' })
        .expect(200);

      expect(reportResponse.body.success).toBe(true);
      expect(reportResponse.body.data).toHaveProperty('fundMetrics');
      expect(reportResponse.body.data).toHaveProperty('investorPerformance');
    });
  });

  describe('Error Handling and Validation', () => {
    it('should handle invalid authentication', async () => {
      await request(app).get('/api/funds').expect(401);

      await request(app)
        .get('/api/funds')
        .set('Authorization', 'Bearer invalid-token')
        .expect(401);
    });

    it('should validate request data and prevent admin self-registration', async () => {
      await request(app)
        .post('/api/auth/register')
        .send({
          email: 'elevate@example.com',
          password: 'Password123!',
          firstName: 'Bad',
          lastName: 'Actor',
          role: 'admin',
        })
        // Refused by the registration policy (only an authenticated admin may create an admin).
        .expect(403);

      await request(app)
        .post('/api/funds')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ name: 'Incomplete Fund' })
        .expect(400);

      await request(app)
        .post('/api/investors')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Test Investor',
          legalName: 'Test Investor LLC',
          type: 'institution',
          domicile: 'US',
          primaryEmail: 'invalid-email-format',
        })
        .expect(400);

      const valFamily = await createTestFundFamily({ name: 'Validation FF', code: 'VALFF' });
      const valFund = await createTestFund(valFamily.id, { name: 'Validation Fund', code: 'VALF' });
      await request(app)
        .post('/api/waterfall/calculate')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          fundId: valFund.id,
          distributionAmount: '0',
          distributionDate: '2024-01-01',
        })
        .expect(400);
    });

    it('should handle duplicate fund family code with 409', async () => {
      await createTestFundFamily({
        name: 'Constraint Test Family',
        code: 'DUPCODE',
      });

      await request(app)
        .post('/api/fund-families')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          name: 'Constraint Test Family 2',
          code: 'DUPCODE',
          managementCompany: 'Mgmt LLC',
          primaryCurrency: 'USD',
          fiscalYearEnd: '12-31',
        })
        .expect(409);
    });
  });

  describe('Performance and Scalability', () => {
    it('should handle multiple concurrent requests', async () => {
      const promises = Array.from({ length: 10 }, () =>
        request(app).get('/api/funds').set('Authorization', `Bearer ${authToken}`)
      );

      const responses = await Promise.all(promises);
      responses.forEach((response) => {
        expect(response.status).toBe(200);
      });
    });

    it('should paginate large result sets', async () => {
      const fundFamily = await createTestFundFamily({
        name: 'Pagination Test Family',
        description: 'Test fund family for pagination',
      });

      const fundPromises = Array.from({ length: 25 }, (_, i) =>
        createTestFund(fundFamily.id, {
          name: `Pagination Fund ${i + 1}`,
          type: 'master',
          targetSize: '10000000.00',
          managementFeeRate: '0.02',
          carriedInterestRate: '0.20',
          preferredReturnRate: '0.08',
          vintage: 2024,
          status: 'investing',
        })
      );

      await Promise.all(fundPromises);

      const page1Response = await request(app)
        .get('/api/funds')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ page: 1, limit: 10 })
        .expect(200);

      expect(page1Response.body.data.length).toBe(10);
      expect(page1Response.body.pagination.total).toBe(25);
      expect(page1Response.body.pagination.totalPages).toBe(3);

      const page3Response = await request(app)
        .get('/api/funds')
        .set('Authorization', `Bearer ${authToken}`)
        .query({ page: 3, limit: 10 })
        .expect(200);

      expect(page3Response.body.data.length).toBe(5);
    });
  });

  describe('Data Consistency', () => {
    it('should create capital calls and update investor commitments consistently', async () => {
      const fundFamily = await createTestFundFamily({
        name: 'Consistency Test Family',
        description: 'Test fund family for consistency',
      });

      const fund = await createTestFund(fundFamily.id, {
        name: 'Consistency Test Fund',
        type: 'master',
        targetSize: '100000000.00',
        managementFeeRate: '0.02',
        carriedInterestRate: '0.20',
        preferredReturnRate: '0.08',
        vintage: 2024,
        status: 'investing',
      });

      const investor = await createTestInvestor({
        name: 'Consistency Test Investor',
        entityType: 'pension_fund',
        primaryEmail: 'consistency@test.com',
      });

      await createTestCommitment({
        fundId: fund.id,
        investorEntityId: investor.id,
        commitmentAmount: '10000000.00',
        unfundedCommitment: '10000000.00',
        commitmentDate: new Date('2024-01-01'),
        status: 'active',
      });

      await request(app)
        .post('/api/capital-activities/capital-calls')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          fundId: fund.id,
          eventNumber: 'CC-CONS-1',
          eventDate: '2024-03-01',
          dueDate: '2024-03-15',
          description: 'Consistency test call',
          totalAmount: '5000000',
          allocationMethod: 'pro_rata',
        })
        .expect(201);

      const portfolioResponse = await request(app)
        .get(`/api/investors/${investor.id}/portfolio`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(portfolioResponse.body.success).toBe(true);
      expect(portfolioResponse.body.data.commitments).toHaveLength(1);
    });

    it('refuses a capital call larger than the unfunded commitments and keeps nothing of it', async () => {
      const fundFamily = await createTestFundFamily({ name: 'Over-call Family', description: 'Over-call' });
      const fund = await createTestFund(fundFamily.id, { name: 'Over-call Fund', type: 'master', status: 'investing' });
      const investor = await createTestInvestor({ name: 'Over-call Investor', primaryEmail: 'overcall@test.com' });
      await createTestCommitment({
        fundId: fund.id,
        investorEntityId: investor.id,
        commitmentAmount: '10000000.00',
        unfundedCommitment: '4000000.00',
        commitmentDate: new Date('2024-01-01'),
        status: 'active',
      });

      const response = await request(app)
        .post('/api/capital-activities/capital-calls')
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          fundId: fund.id,
          eventNumber: 'CC-OVER-1',
          eventDate: '2024-03-01',
          description: 'Larger than what is unfunded',
          totalAmount: '4000000.01',
          allocationMethod: 'pro_rata',
        })
        .expect(400);

      expect(response.body.error).toBe(
        'The call of 4000000.01 is larger than the 4000000.00 still unfunded on the commitments it covers'
      );
      const [kept] = await sequelize.query('SELECT COUNT(*)::int AS count FROM "CapitalActivities" WHERE fund_id = :fundId', {
        replacements: { fundId: fund.id },
      });
      expect(kept).toEqual([{ count: 0 }]);
    });
  });
});
