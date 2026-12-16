import request from 'supertest';
import app from '../src/app';
import { sequelize, Fund, FundFamily, InvestorEntity, InvestorClass, Commitment, Transaction, CreditFacility } from '../src/models';
import {
  createTestUser,
  createTestFundFamily,
  createTestFund,
  createTestInvestor,
  createTestCommitment,
  TEST_USER_PASSWORD,
} from './helpers/testData';

describe('API Integration Tests', () => {
  let authToken: string;
  let testFundFamilyId: number;
  let testFundId: number;
  let testInvestorId: number;

  beforeAll(async () => {
    // Sync database
    await sequelize.sync({ force: true });
    
    // Create test user and get auth token
    const testUser = await createTestUser();
    
    const authResponse = await request(app)
      .post('/api/auth/login')
      .send({
        email: testUser.email,
        password: 'TestPassword123!'
      });
    
    authToken = authResponse.body.data.token;
    
    // Create test data
    const fundFamily = await createTestFundFamily();
    testFundFamilyId = fundFamily.id;
    
    const fund = await createTestFund(testFundFamilyId);
    testFundId = fund.id;
    
    const investor = await createTestInvestor();
    testInvestorId = investor.id;
  });

  afterAll(async () => {
    await sequelize.close();
  });

  describe('Fund Endpoints', () => {
    describe('POST /api/funds', () => {
      it('should create a new fund', async () => {
        const fundData = {
          fundFamilyId: testFundFamilyId,
          name: 'Test Fund 2',
          code: 'TF2',
          type: 'master',
          vintage: 2024,
          targetSize: '100000000',
          managementFeeRate: '0.02',
          carriedInterestRate: '0.20',
          preferredReturnRate: '0.08'
        };

        const response = await request(app)
          .post('/api/funds')
          .set('Authorization', `Bearer ${authToken}`)
          .send(fundData)
          .expect(201);

        expect(response.body.success).toBe(true);
        expect(response.body.data.name).toBe(fundData.name);
        expect(response.body.data.code).toBe(fundData.code);
      });

      it('should validate required fields', async () => {
        const response = await request(app)
          .post('/api/funds')
          .set('Authorization', `Bearer ${authToken}`)
          .send({})
          .expect(400);

        expect(response.body.success).toBe(false);
      });
    });

    describe('GET /api/funds', () => {
      it('should return paginated funds', async () => {
        const response = await request(app)
          .get('/api/funds')
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toBeInstanceOf(Array);
        expect(response.body.pagination).toBeDefined();
      });

      it('should filter funds by status', async () => {
        const response = await request(app)
          .get('/api/funds?status=fundraising')
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
      });
    });

    describe('GET /api/funds/:id', () => {
      it('should return fund by id', async () => {
        const response = await request(app)
          .get(`/api/funds/${testFundId}`)
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data.id).toBe(testFundId);
      });

      it('should return 404 for non-existent fund', async () => {
        const response = await request(app)
          .get('/api/funds/99999')
          .set('Authorization', `Bearer ${authToken}`)
          .expect(404);

        expect(response.body.success).toBe(false);
      });
    });

    describe('GET /api/funds/:id/metrics', () => {
      it('should return fund metrics', async () => {
        const response = await request(app)
          .get(`/api/funds/${testFundId}/metrics`)
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('totalCommitments');
        expect(response.body.data).toHaveProperty('callRate');
      });
    });
  });

  describe('Investor Endpoints', () => {
    describe('POST /api/investors', () => {
      it('should create a new investor', async () => {
        const investorData = {
          name: 'Test Investor 2',
          legalName: 'Test Investor 2 LLC',
          type: 'institution',
          domicile: 'US'
        };

        const response = await request(app)
          .post('/api/investors')
          .set('Authorization', `Bearer ${authToken}`)
          .send(investorData)
          .expect(201);

        expect(response.body.success).toBe(true);
        expect(response.body.data.name).toBe(investorData.name);
      });
    });

    describe('GET /api/investors', () => {
      it('should return paginated investors', async () => {
        const response = await request(app)
          .get('/api/investors')
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toBeInstanceOf(Array);
      });
    });

    describe('GET /api/investors/:id/portfolio', () => {
      it('should return investor portfolio', async () => {
        const response = await request(app)
          .get(`/api/investors/${testInvestorId}/portfolio`)
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('portfolioMetrics');
      });
    });

    describe('PATCH /api/investors/:id/kyc-status', () => {
      it('should update KYC status', async () => {
        const response = await request(app)
          .patch(`/api/investors/${testInvestorId}/kyc-status`)
          .set('Authorization', `Bearer ${authToken}`)
          .send({ kycStatus: 'approved' })
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data.kycStatus).toBe('approved');
      });
    });
  });

  describe('Commitment Endpoints', () => {
    let testCommitmentId: number;

    describe('POST /api/commitments', () => {
      it('should create a new commitment', async () => {
        // First create an investor class via /api/investor-classes
        const investorClass = await request(app)
          .post('/api/investor-classes')
          .set('Authorization', `Bearer ${authToken}`)
          .send({
            fundId: testFundId,
            name: 'Class A',
            code: 'CLS-A',
            managementFeeRate: '0.02',
            carriedInterestRate: '0.20',
            preferredReturnRate: '0.08'
          })
          .expect(201);

        const commitmentData = {
          fundId: testFundId,
          investorEntityId: testInvestorId,
          investorClassId: investorClass.body.data.id,
          commitmentAmount: '1000000',
          commitmentDate: new Date().toISOString()
        };

        const response = await request(app)
          .post('/api/commitments')
          .set('Authorization', `Bearer ${authToken}`)
          .send(commitmentData)
          .expect(201);

        expect(response.body.success).toBe(true);
        testCommitmentId = response.body.data.id;
      });
    });

    describe('GET /api/commitments/:id/summary', () => {
      it('should return commitment summary', async () => {
        const response = await request(app)
          .get(`/api/commitments/${testCommitmentId}/summary`)
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('financial');
      });
    });
  });

  describe('Transaction Endpoints', () => {
    let testTransactionId: number;

    describe('POST /api/transactions', () => {
      it('should create a new transaction', async () => {
        // First need a commitment - using the one created above
        const commitments = await request(app)
          .get('/api/commitments')
          .set('Authorization', `Bearer ${authToken}`);

        const commitment = commitments.body.data[0];

        const transactionData = {
          fundId: testFundId,
          commitmentId: commitment.id,
          transactionDate: new Date().toISOString(),
          transactionType: 'capital_call',
          transactionCode: 'CC001',
          description: 'Test capital call',
          amount: '100000',
          direction: 'debit'
        };

        const response = await request(app)
          .post('/api/transactions')
          .set('Authorization', `Bearer ${authToken}`)
          .send(transactionData)
          .expect(201);

        expect(response.body.success).toBe(true);
        testTransactionId = response.body.data.id;
      });
    });

    describe('GET /api/transactions/summary', () => {
      it('should return transaction summary', async () => {
        const response = await request(app)
          .get('/api/transactions/summary')
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('summary');
      });
    });

    describe('POST /api/transactions/:id/reverse', () => {
      it('should reverse a transaction', async () => {
        const response = await request(app)
          .post(`/api/transactions/${testTransactionId}/reverse`)
          .set('Authorization', `Bearer ${authToken}`)
          .send({ reason: 'Test reversal' })
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('reversalTransaction');
      });
    });
  });

  describe('Report Endpoints', () => {
    describe('GET /api/reports/dashboard', () => {
      it('should return dashboard metrics', async () => {
        const response = await request(app)
          .get('/api/reports/dashboard')
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('fundMetrics');
        expect(response.body.data).toHaveProperty('investorMetrics');
      });
    });

    describe('GET /api/reports/fund/:fundId/performance', () => {
      it('should return fund performance report', async () => {
        const response = await request(app)
          .get(`/api/reports/fund/${testFundId}/performance`)
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('fundMetrics');
        expect(response.body.data).toHaveProperty('investorPerformance');
      });
    });

    describe('GET /api/reports/investor/:investorId/portfolio', () => {
      it('should return investor portfolio report', async () => {
        const response = await request(app)
          .get(`/api/reports/investor/${testInvestorId}/portfolio`)
          .set('Authorization', `Bearer ${authToken}`)
          .expect(200);

        expect(response.body.success).toBe(true);
        expect(response.body.data).toHaveProperty('overallMetrics');
      });
    });
  });

  // A field the route does not offer must not reach the row: it is dropped (routes whose validator
  // lists the fields) or refused with a 400 (columns the route keeps for other endpoints).
  describe('Request bodies reach the database only through the fields a route offers', () => {
    const EPOCH = '2001-01-01T00:00:00.000Z';
    let analystToken: string;
    let otherFundId: number;

    const send = (method: 'post' | 'patch' | 'put', url: string, body: object, token = authToken) =>
      request(app)[method](url).set('Authorization', `Bearer ${token}`).send(body);
    const createdIn2001 = (row: { createdAt?: Date } | null) => row?.createdAt?.toISOString() === EPOCH;

    beforeAll(async () => {
      const analyst = await createTestUser({ role: 'analyst' });
      const login = await request(app).post('/api/auth/login').send({ email: analyst.email, password: TEST_USER_PASSWORD });
      analystToken = login.body.data.token;
      otherFundId = (await createTestFund(testFundFamilyId)).id;
    });

    it('POST /api/funds ignores id and timestamps', async () => {
      const res = await send('post', '/api/funds', {
        fundFamilyId: testFundFamilyId, name: 'MA Fund', code: 'MAF1', type: 'master', vintage: 2024,
        targetSize: '1000', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
        id: 900001, createdAt: EPOCH,
      });
      expect(res.status).toBe(201);
      expect(res.body.data.id).not.toBe(900001);
      expect(createdIn2001(await Fund.findByPk(res.body.data.id))).toBe(false);
    });

    it('PATCH /api/funds/:id ignores id and timestamps', async () => {
      const fund = await createTestFund(testFundFamilyId);
      const res = await send('patch', `/api/funds/${fund.id}`, { name: 'Renamed', id: 900002, createdAt: EPOCH });
      expect(res.status).toBe(200);
      const row = await Fund.findByPk(fund.id);
      expect(row?.name).toBe('Renamed');
      expect(createdIn2001(row)).toBe(false);
      expect(await Fund.findByPk(900002)).toBeNull();
    });

    it('POST and PATCH /api/fund-families ignore id and timestamps', async () => {
      const created = await send('post', '/api/fund-families', {
        name: 'MA Family', code: 'MAFF1', managementCompany: 'MA LLC', id: 900003, createdAt: EPOCH,
      });
      expect(created.status).toBe(201);
      expect(created.body.data.id).not.toBe(900003);
      const res = await send('patch', `/api/fund-families/${created.body.data.id}`, { name: 'Renamed', id: 900004, createdAt: EPOCH });
      expect(res.status).toBe(200);
      const row = await FundFamily.findByPk(created.body.data.id);
      expect(row?.name).toBe('Renamed');
      expect(createdIn2001(row)).toBe(false);
    });

    it('POST and PATCH /api/investors ignore KYC and AML status, id and timestamps', async () => {
      const created = await send('post', '/api/investors', {
        name: 'MA Investor', legalName: 'MA Investor LLC', type: 'individual', domicile: 'US',
        kycStatus: 'approved', amlStatus: 'approved', id: 900005, createdAt: EPOCH,
      });
      expect(created.status).toBe(201);
      expect(created.body.data.id).not.toBe(900005);
      const res = await send('patch', `/api/investors/${created.body.data.id}`, {
        name: 'Renamed', kycStatus: 'approved', amlStatus: 'approved', createdAt: EPOCH,
      });
      expect(res.status).toBe(200);
      const row = await InvestorEntity.findByPk(created.body.data.id);
      expect(row?.name).toBe('Renamed');
      expect(row?.kycStatus).toBe('pending');
      expect(row?.amlStatus).toBe('pending');
      expect(createdIn2001(row)).toBe(false);
    });

    it('POST and PATCH investor classes keep the fund of the URL or row', async () => {
      const created = await send('post', `/api/funds/${testFundId}/investor-classes`, {
        name: 'MA Class', code: 'MA-1', fundId: otherFundId, id: 900006, createdAt: EPOCH,
      });
      expect(created.status).toBe(201);
      expect(created.body.data.fundId).toBe(testFundId);
      expect(created.body.data.id).not.toBe(900006);
      const res = await send('patch', `/api/investor-classes/${created.body.data.id}`, { name: 'Renamed', fundId: otherFundId, createdAt: EPOCH });
      expect(res.status).toBe(200);
      const row = await InvestorClass.findByPk(created.body.data.id);
      expect(row?.name).toBe('Renamed');
      expect(row?.fundId).toBe(testFundId);
      expect(createdIn2001(row)).toBe(false);
    });

    // For each extra field: the answer, and whether the value sent is now in the row.
    const probe = async (
      method: 'patch' | 'put',
      url: string,
      base: object,
      extras: Record<string, unknown>[],
      read: () => Promise<{ get(key: string): unknown } | null>,
      token = authToken
    ) => {
      const same = (stored: unknown, sent: unknown) =>
        typeof sent === 'object' ? JSON.stringify(stored) === JSON.stringify(sent) : String(stored) === String(sent) || Number(stored) === Number(sent);
      const results = [];
      for (const extra of extras) {
        const [field, value] = Object.entries(extra)[0];
        const res = await send(method, url, { ...base, ...extra }, token);
        results.push({ field, status: res.status, written: same((await read())?.get(field), value) });
      }
      return results;
    };
    const refusedAll = (fields: string[]) => fields.map((field) => ({ field, status: 400, written: false }));

    it('PATCH /api/commitments/:id refuses the fund, class, status, side letter and computed figures', async () => {
      const commitment = await createTestCommitment({
        fundId: testFundId, investorEntityId: testInvestorId, commitmentAmount: '1000000', commitmentDate: new Date(),
      });
      const otherClass = await InvestorClass.create({
        fundId: otherFundId, name: 'Other', code: 'OTHER', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
      });
      const extras = [
        { fundId: otherFundId },
        { investorEntityId: (await createTestInvestor()).id },
        { investorClassId: otherClass.id },
        { status: 'cancelled' },
        { sideLetterTerms: { mfn: true } },
        { capitalCalled: '999' },
        { unfundedCommitment: '1' },
        { createdAt: EPOCH },
      ];
      const results = await probe('patch', `/api/commitments/${commitment.id}`, { notes: 'edited' }, extras, () => Commitment.findByPk(commitment.id), analystToken);
      expect(results).toEqual(refusedAll(extras.map((e) => Object.keys(e)[0])));
      expect((await Commitment.findByPk(commitment.id))?.notes ?? null).toBeNull();

      const ok = await send('patch', `/api/commitments/${commitment.id}`, { notes: 'edited' }, analystToken);
      expect(ok.status).toBe(200);
      expect((await Commitment.findByPk(commitment.id))?.notes).toBe('edited');
    });

    it('PATCH /api/transactions/:id refuses the reversal flags, links and amounts', async () => {
      const commitment = await createTestCommitment({
        fundId: testFundId, investorEntityId: testInvestorId, commitmentAmount: '1000000', commitmentDate: new Date(),
      });
      const transaction = await Transaction.create({
        fundId: testFundId, commitmentId: commitment.id, transactionDate: new Date(), effectiveDate: new Date(),
        transactionType: 'capital_call', transactionCode: 'MA1', description: 'MA', amount: '100', direction: 'debit',
      } as never);
      const extras = [
        { reversalOfId: transaction.id },
        { fundId: otherFundId },
        { amount: '5' },
        { baseAmount: '5' },
        { exchangeRate: '2' },
        { currency: 'EUR' },
        { batchId: 'forged' },
        { createdAt: EPOCH },
        // Last: once a transaction is marked reversed, every later edit is refused.
        { isReversed: true },
      ];
      const results = await probe('patch', `/api/transactions/${transaction.id}`, { description: 'edited' }, extras, () => Transaction.findByPk(transaction.id));
      expect(results).toEqual(refusedAll(extras.map((e) => Object.keys(e)[0])));
      expect((await Transaction.findByPk(transaction.id))?.description).toBe('MA');

      const ok = await send('patch', `/api/transactions/${transaction.id}`, { description: 'edited' });
      expect(ok.status).toBe(200);
      expect((await Transaction.findByPk(transaction.id))?.description).toBe('edited');
    });

    it('PUT /api/credit-facilities/:id refuses the fund and the balances', async () => {
      const facility = await CreditFacility.create({
        fundId: testFundId, facilityName: 'MA Line', lender: 'Bank', facilityType: 'revolving',
        totalCommitment: '1000.00', outstandingBalance: '400.00', availableAmount: '600.00', interestRate: '0.05',
        rateType: 'fixed', maturityDate: new Date('2030-01-01'), effectiveDate: new Date('2024-01-01'),
        facilityStatus: 'active', borrowingBaseRequired: false, covenants: {}, securityInterest: {}, guarantors: [], keyTerms: {},
      });
      const extras = [
        { fundId: otherFundId },
        { outstandingBalance: '0.00' },
        { availableAmount: '99999.00' },
        { facilityType: 'bridge' },
        { createdAt: EPOCH },
      ];
      const results = await probe('put', `/api/credit-facilities/${facility.id}`, { facilityName: 'Edited' }, extras, () => CreditFacility.findByPk(facility.id));
      expect(results).toEqual(refusedAll(extras.map((e) => Object.keys(e)[0])));
      expect((await CreditFacility.findByPk(facility.id))?.facilityName).toBe('MA Line');

      const ok = await send('put', `/api/credit-facilities/${facility.id}`, { facilityName: 'Edited' });
      expect(ok.status).toBe(200);
      expect((await CreditFacility.findByPk(facility.id))?.facilityName).toBe('Edited');
    });
  });

  describe('Authentication', () => {
    it('should reject requests without auth token', async () => {
      const response = await request(app)
        .get('/api/funds')
        .expect(401);

      expect(response.body.success).toBe(false);
    });

    it('should reject requests with invalid auth token', async () => {
      const response = await request(app)
        .get('/api/funds')
        .set('Authorization', 'Bearer invalid-token')
        .expect(401);

      expect(response.body.success).toBe(false);
    });
  });

  describe('Error Handling', () => {
    it('should handle validation errors', async () => {
      const response = await request(app)
        .post('/api/funds')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ name: '' })
        .expect(400);

      expect(response.body.success).toBe(false);
      expect(response.body.error).toBeDefined();
    });

    it('should handle not found errors', async () => {
      const response = await request(app)
        .get('/api/funds/99999')
        .set('Authorization', `Bearer ${authToken}`)
        .expect(404);

      expect(response.body.success).toBe(false);
    });
  });
});