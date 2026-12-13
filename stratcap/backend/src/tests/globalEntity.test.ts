import request from 'supertest';
import app from '../app';
import User from '../models/User';
import Fund from '../models/Fund';
import FundFamily from '../models/FundFamily';
import InvestorEntity from '../models/InvestorEntity';
import Commitment from '../models/Commitment';
import Investment from '../models/Investment';
import { InvestorClass } from '../models/InvestorClass';
import GlobalEntity from '../models/GlobalEntity';
import { sequelize } from '../models';
import { generateTestToken } from '../utils/testHelpers';

describe('Global Entity Management API', () => {
  let authToken: string;
  let viewerToken: string;
  let testUser: User;
  let viewerUser: User;
  let testFundFamily: FundFamily;
  let testFund1: Fund;
  let testFund2: Fund;
  let testInvestor1: InvestorEntity;
  let testInvestor2: InvestorEntity;
  let testInvestment1: Investment;
  let testInvestorClass1: InvestorClass;
  let testInvestorClass2: InvestorClass;
  let geFund1: GlobalEntity;
  let geFund2: GlobalEntity;

  beforeAll(async () => {
    await sequelize.query(
      'TRUNCATE TABLE "AuditLogs", "GlobalEntities", "Commitments", "Investments", "InvestorClasses", "InvestorEntities", "Funds", "FundFamilies", "Users" RESTART IDENTITY CASCADE'
    );

    testUser = await User.create({
      email: 'global-manager@example.com',
      firstName: 'Test',
      lastName: 'User',
      role: 'manager',
      password: 'password123',
      isActive: true,
    });

    viewerUser = await User.create({
      email: 'global-viewer@example.com',
      firstName: 'Viewer',
      lastName: 'User',
      role: 'viewer',
      password: 'password123',
      isActive: true,
    });

    authToken = generateTestToken({ id: testUser.id, email: testUser.email, role: testUser.role });
    viewerToken = generateTestToken({ id: viewerUser.id, email: viewerUser.email, role: viewerUser.role });

    testFundFamily = await FundFamily.create({
      name: 'Test Fund Family',
      code: 'TFF001',
      description: 'Test fund family for global entity tests',
      managementCompany: 'Test Management Co',
      primaryCurrency: 'USD',
      fiscalYearEnd: '12-31',
    });

    testFund1 = await Fund.create({
      fundFamilyId: testFundFamily.id,
      name: 'Test Fund I',
      code: 'TF1',
      type: 'master',
      vintage: 2020,
      targetSize: '100000000',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      currency: 'USD',
      status: 'investing',
    });

    testFund2 = await Fund.create({
      fundFamilyId: testFundFamily.id,
      name: 'Test Fund II',
      code: 'TF2',
      type: 'master',
      vintage: 2022,
      targetSize: '150000000',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      currency: 'USD',
      status: 'investing',
    });

    testInvestorClass1 = await InvestorClass.create({
      fundId: testFund1.id,
      name: 'Class A',
      code: 'A',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      isDefault: true,
      priority: 1,
    });

    testInvestorClass2 = await InvestorClass.create({
      fundId: testFund2.id,
      name: 'Class A',
      code: 'A',
      managementFeeRate: '0.02',
      carriedInterestRate: '0.20',
      preferredReturnRate: '0.08',
      isDefault: true,
      priority: 1,
    });

    testInvestor1 = await InvestorEntity.create({
      name: 'Pension Fund Alpha',
      legalName: 'Pension Fund Alpha Inc.',
      type: 'institution',
      entityType: 'pension_fund',
      domicile: 'US',
      accreditedInvestor: true,
      qualifiedPurchaser: true,
      kycStatus: 'approved',
      amlStatus: 'approved',
    });

    testInvestor2 = await InvestorEntity.create({
      name: 'Sovereign Wealth Beta',
      legalName: 'Sovereign Wealth Beta Fund',
      type: 'institution',
      entityType: 'sovereign_wealth',
      domicile: 'DE',
      accreditedInvestor: true,
      qualifiedPurchaser: true,
      kycStatus: 'approved',
      amlStatus: 'approved',
    });

    await Commitment.create({
      fundId: testFund1.id,
      investorEntityId: testInvestor1.id,
      investorClassId: testInvestorClass1.id,
      commitmentAmount: '25000000',
      commitmentDate: new Date('2020-01-01'),
      capitalCalled: '15000000',
      capitalReturned: '5000000',
      unfundedCommitment: '10000000',
      preferredReturn: '1200000',
      carriedInterest: '0',
      status: 'active',
    });

    await Commitment.create({
      fundId: testFund1.id,
      investorEntityId: testInvestor2.id,
      investorClassId: testInvestorClass1.id,
      commitmentAmount: '50000000',
      commitmentDate: new Date('2020-01-01'),
      capitalCalled: '30000000',
      capitalReturned: '8000000',
      unfundedCommitment: '20000000',
      preferredReturn: '2400000',
      carriedInterest: '0',
      status: 'active',
    });

    await Commitment.create({
      fundId: testFund2.id,
      investorEntityId: testInvestor1.id,
      investorClassId: testInvestorClass2.id,
      commitmentAmount: '30000000',
      commitmentDate: new Date('2022-01-01'),
      capitalCalled: '10000000',
      capitalReturned: '0',
      unfundedCommitment: '20000000',
      preferredReturn: '800000',
      carriedInterest: '0',
      status: 'active',
    });

    testInvestment1 = await Investment.create({
      fundId: testFund1.id,
      name: 'TechCorp Inc',
      code: 'TECH001',
      investmentType: 'equity',
      sector: 'Technology',
      geography: 'North America',
      investmentDate: new Date('2021-06-01'),
      initialCost: '15000000',
      currentValue: '25000000',
      realizedValue: '0',
      unrealizedValue: '25000000',
      totalValue: '25000000',
      multiple: '1.667',
      status: 'active',
    });

    const riskLow = { riskLevel: 'low' as const, factors: [], lastAssessed: new Date() };
    const compliant = { status: 'compliant' as const, lastChecked: new Date(), issues: [] };

    geFund1 = await GlobalEntity.create({
      entityType: 'fund',
      entityId: testFund1.id,
      name: testFund1.name,
      description: 'Global Fund I',
      tags: ['vintage:2020', 'asset:private_equity'],
      relationships: [
        { entityType: 'investor', entityId: testInvestor1.id, relationshipType: 'lp', strength: 0.8 },
        { entityType: 'investor', entityId: testInvestor2.id, relationshipType: 'lp', strength: 0.9 },
        { entityType: 'investment', entityId: testInvestment1.id, relationshipType: 'portfolio', strength: 0.95 },
      ],
      metrics: { totalCommitments: 75000000, totalDrawdowns: 45000000, totalDistributions: 13000000, nav: 25000000, irr: 18, multiple: 1.5, performanceScore: 88 },
      performanceData: [
        { date: new Date('2023-01-01'), metric: 'performance', value: 82 },
        { date: new Date('2024-01-01'), metric: 'performance', value: 88 },
      ],
      riskProfile: riskLow,
      compliance: compliant,
    });

    geFund2 = await GlobalEntity.create({
      entityType: 'fund',
      entityId: testFund2.id,
      name: testFund2.name,
      description: 'Global Fund II',
      tags: ['vintage:2022'],
      relationships: [
        { entityType: 'investor', entityId: testInvestor1.id, relationshipType: 'lp', strength: 0.75 },
      ],
      metrics: { totalCommitments: 30000000, totalDrawdowns: 10000000, totalDistributions: 0, nav: 10000000, irr: 12, multiple: 1.2, performanceScore: 76 },
      performanceData: [
        { date: new Date('2023-01-01'), metric: 'performance', value: 70 },
        { date: new Date('2024-01-01'), metric: 'performance', value: 76 },
      ],
      riskProfile: riskLow,
      compliance: compliant,
    });

    await GlobalEntity.create({
      entityType: 'investor',
      entityId: testInvestor1.id,
      name: testInvestor1.name,
      description: 'Pension LP',
      tags: ['type:pension', 'region:north_america'],
      relationships: [
        { entityType: 'fund', entityId: testFund1.id, relationshipType: 'lp', strength: 0.8 },
        { entityType: 'fund', entityId: testFund2.id, relationshipType: 'lp', strength: 0.75 },
      ],
      metrics: { totalCommitments: 55000000, totalDrawdowns: 25000000, totalDistributions: 5000000, performanceScore: 84 },
      performanceData: [{ date: new Date('2024-01-01'), metric: 'performance', value: 84 }],
      riskProfile: riskLow,
      compliance: compliant,
    });

    await GlobalEntity.create({
      entityType: 'investor',
      entityId: testInvestor2.id,
      name: testInvestor2.name,
      description: 'Sovereign LP',
      tags: ['type:sovereign', 'region:europe'],
      relationships: [
        { entityType: 'fund', entityId: testFund1.id, relationshipType: 'lp', strength: 0.9 },
      ],
      metrics: { totalCommitments: 50000000, totalDrawdowns: 30000000, totalDistributions: 8000000, performanceScore: 80 },
      performanceData: [{ date: new Date('2024-01-01'), metric: 'performance', value: 80 }],
      riskProfile: riskLow,
      compliance: compliant,
    });

    await GlobalEntity.create({
      entityType: 'investment',
      entityId: testInvestment1.id,
      name: testInvestment1.name,
      description: 'Tech equity investment',
      tags: ['sector:technology', 'geo:north_america'],
      relationships: [
        { entityType: 'fund', entityId: testFund1.id, relationshipType: 'holding', strength: 0.95 },
      ],
      metrics: { totalInvested: 15000000, currentValue: 25000000, multiple: 1.667, irr: 24 },
      performanceData: [{ date: new Date('2024-01-01'), metric: 'performance', value: 92 }],
      riskProfile: riskLow,
      compliance: compliant,
    });
  });

  afterAll(async () => {
    await sequelize.query(
      'TRUNCATE TABLE "AuditLogs", "GlobalEntities", "Commitments", "Investments", "InvestorClasses", "InvestorEntities", "Funds", "FundFamilies", "Users" RESTART IDENTITY CASCADE'
    );
  });

  describe('GET /api/global-entities/directory', () => {
    it('returns unified entity directory', async () => {
      const response = await request(app)
        .get('/api/global-entities/directory')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(Array.isArray(response.body.data)).toBe(true);
      expect(response.body.data.length).toBeGreaterThanOrEqual(5);
    });
  });

  describe('GET /api/global-entities/metrics', () => {
    it('should get global entity metrics', async () => {
      const response = await request(app)
        .get('/api/global-entities/metrics')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.entitiesAnalyzed).toBe(5);
      expect(response.body.data.metrics).toHaveProperty('totalEntities');
      expect(response.body.data.metrics).toHaveProperty('entityBreakdown');
      expect(response.body.data.metrics).toHaveProperty('relationshipStrength');
    });
  });

  describe('GET /api/global-entities/investors/:investorId/summary', () => {
    it('should get investor summary', async () => {
      const response = await request(app)
        .get(`/api/global-entities/investors/${testInvestor1.id}/summary`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.investor.entityId).toBe(testInvestor1.id);
      expect(response.body.data.portfolio.totalFunds).toBe(2);
      expect(response.body.data.relationships).toHaveLength(2);
    });

    it('should return 404 for non-existent investor', async () => {
      const response = await request(app)
        .get('/api/global-entities/investors/non-existent-id/summary')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);

      expect(response.body.success).toBe(false);
    });
  });

  describe('GET /api/global-entities/funds/:fundId/summary', () => {
    it('should get fund summary', async () => {
      const response = await request(app)
        .get(`/api/global-entities/funds/${testFund1.id}/summary`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.fund.entityId).toBe(testFund1.id);
      expect(response.body.data.investors).toHaveLength(2);
      expect(response.body.data.investments).toHaveLength(1);
    });
  });

  describe('GET /api/global-entities/investments/:investmentId/summary', () => {
    it('should get investment summary', async () => {
      const response = await request(app)
        .get(`/api/global-entities/investments/${testInvestment1.id}/summary`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.investment.entityId).toBe(testInvestment1.id);
      expect(response.body.data.relatedFunds).toHaveLength(1);
      expect(response.body.data).toHaveProperty('performanceMetrics');
    });
  });

  describe('GET /api/global-entities/search', () => {
    it('should search for investors', async () => {
      const response = await request(app)
        .get('/api/global-entities/search')
        .query({
          entityType: 'investor',
          limit: 10,
        })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.entities).toHaveLength(2);
      expect(response.body.data.pagination).toHaveProperty('limit', 10);
      expect(response.body.data.pagination).toHaveProperty('total', 2);
    });

    it('should search for funds', async () => {
      const response = await request(app)
        .get('/api/global-entities/search')
        .query({
          entityType: 'fund',
          limit: 10,
        })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.entities).toHaveLength(2);
    });

    it('should search with text query', async () => {
      const response = await request(app)
        .get('/api/global-entities/search')
        .query({
          query: 'Pension',
          limit: 10,
        })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.entities).toHaveLength(1);
      expect(response.body.data.entities[0].name).toContain('Pension');
    });
  });

  describe('GET /api/global-entities/investors/:investorId/portfolio', () => {
    it('should get investor portfolio', async () => {
      const response = await request(app)
        .get(`/api/global-entities/investors/${testInvestor1.id}/portfolio`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.investorId).toBe(testInvestor1.id);
      expect(response.body.data.funds).toHaveLength(2);
      expect(response.body.data.summary).toHaveProperty('totalCommitments');
    });

    it('should get investor portfolio omitting metrics when requested', async () => {
      const response = await request(app)
        .get(`/api/global-entities/investors/${testInvestor1.id}/portfolio`)
        .query({ includeMetrics: 'false' })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.funds[0].metrics).toBeNull();
    });
  });

  describe('GET /api/global-entities/funds/:fundId/investor-base', () => {
    it('should get fund investor base', async () => {
      const response = await request(app)
        .get(`/api/global-entities/funds/${testFund1.id}/investor-base`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.fundId).toBe(testFund1.id);
      expect(response.body.data.totalInvestors).toBe(2);
      expect(response.body.data.investors).toHaveLength(2);
      expect(response.body.data).toHaveProperty('diversification');
    });
  });

  describe('GET /api/global-entities/relationship-map', () => {
    it('should get relationship map', async () => {
      const response = await request(app)
        .get('/api/global-entities/relationship-map')
        .query({ entityType: 'fund', entityId: testFund1.id })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveProperty('entity');
      expect(response.body.data.relationships.length).toBeGreaterThan(0);
    });
  });

  describe('GET /api/global-entities/analytics/cross-fund', () => {
    it('should get cross-fund analytics', async () => {
      const response = await request(app)
        .get('/api/global-entities/analytics/cross-fund')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.funds).toHaveLength(2);
      expect(response.body.data).toHaveProperty('comparison');
      expect(response.body.data).toHaveProperty('correlations');
    });
  });

  describe('GET /api/global-entities/performance-comparison', () => {
    it('should compare fund performance', async () => {
      const response = await request(app)
        .get('/api/global-entities/performance-comparison')
        .query({
          entityIds: `${geFund1.id},${geFund2.id}`,
        })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
      expect(response.body.data.entities).toHaveLength(2);
      expect(response.body.data.rankings).toHaveLength(2);
      expect(response.body.data.benchmark).toHaveProperty('average');
    });

    it('should require entityIds', async () => {
      const response = await request(app)
        .get('/api/global-entities/performance-comparison')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(400);

      expect(response.body.success).toBe(false);
      expect(response.body.error).toContain('required');
    });
  });

  describe('Authorization tests', () => {
    it('should require authentication for all endpoints', async () => {
      const response = await request(app)
        .get('/api/global-entities/metrics')
        .expect(401);

      expect(response.body.success).toBe(false);
    });

    it('should allow viewer access to summary endpoints', async () => {
      const response = await request(app)
        .get('/api/global-entities/metrics')
        .set('Authorization', `Bearer ${viewerToken}`)
        .expect(200);

      expect(response.body.success).toBe(true);
    });
  });

  describe('Error handling', () => {
    it('should handle invalid investor ID gracefully', async () => {
      const response = await request(app)
        .get('/api/global-entities/investors/invalid-uuid/summary')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);

      expect(response.body.success).toBe(false);
    });

    it('should handle search with invalid parameters', async () => {
      const response = await request(app)
        .get('/api/global-entities/search')
        .query({
          limit: 'invalid',
          offset: 'invalid',
        })
        .set('Authorization', `Bearer ${authToken}`)
        .expect(400);

      expect(response.body.success).toBe(false);
    });
  });
});
