// Shared fast DB bootstrap for Tear models: syncs schema once per process, then truncates per trial.
process.env.NODE_ENV ||= 'test';
process.env.DB_NAME ||= 'stratcap_test';

import {
  sequelize,
  User,
  FundFamily,
  Fund,
  InvestorEntity,
  InvestorClass,
  Commitment,
} from '../../src/models';

let synced = false;
let truncateSql = '';

export async function resetDb(): Promise<void> {
  if (!synced) {
    await sequelize.sync({ force: true });
    const [tables] = await sequelize.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    );
    const names = (tables as Array<{ tablename: string }>).map((t) => `"${t.tablename}"`);
    truncateSql = `TRUNCATE TABLE ${names.join(', ')} RESTART IDENTITY CASCADE`;
    synced = true;
  } else {
    await sequelize.query(truncateSql);
  }
}

export interface SeededFund {
  userId: number;
  fundFamilyId: number;
  fundId: number;
  investorClassId: number;
  investor1Id: number;
  investor2Id: number;
  commitment1Id: number;
  commitment2Id: number;
}

export async function seedFund(opts?: {
  hardCap?: string;
  commitment1?: string;
  commitment2?: string;
}): Promise<SeededFund> {
  const user = await User.create({
    email: 'admin@tear.test',
    password: 'Password123!',
    firstName: 'Tear',
    lastName: 'Admin',
    role: 'admin',
    isActive: true,
  } as any);

  const family = await FundFamily.create({
    name: 'Tear Capital',
    code: 'TC',
    managementCompany: 'Tear GP',
    primaryCurrency: 'USD',
    fiscalYearEnd: '12-31',
    status: 'active',
  } as any);

  const fund = await Fund.create({
    fundFamilyId: family.id,
    name: 'Tear Fund I',
    code: 'TF1',
    type: 'master',
    vintage: 2025,
    targetSize: '1000000.00',
    ...(opts?.hardCap ? { hardCap: opts.hardCap } : {}),
    managementFeeRate: '0.0200',
    carriedInterestRate: '0.2000',
    preferredReturnRate: '0.0800',
    currency: 'USD',
    status: 'investing',
  } as any);

  const cls = await InvestorClass.create({
    fundId: fund.id,
    name: 'Class A',
    code: 'CLASS-A',
    managementFeeRate: '0.0200',
    carriedInterestRate: '0.2000',
    preferredReturnRate: '0.0800',
    isDefault: true,
    priority: 1,
  } as any);

  const inv1 = await InvestorEntity.create({
    name: 'LP One',
    legalName: 'LP One LLC',
    type: 'institution',
    domicile: 'US',
  } as any);

  const inv2 = await InvestorEntity.create({
    name: 'LP Two',
    legalName: 'LP Two LLC',
    type: 'institution',
    domicile: 'US',
  } as any);

  const amt1 = opts?.commitment1 ?? '600000.00';
  const amt2 = opts?.commitment2 ?? '400000.00';

  const c1 = await Commitment.create({
    fundId: fund.id,
    investorEntityId: inv1.id,
    investorClassId: cls.id,
    commitmentAmount: amt1,
    commitmentDate: new Date('2025-01-01T00:00:00.000Z'),
    status: 'active',
    capitalCalled: '0.00',
    capitalReturned: '0.00',
    unfundedCommitment: amt1,
    preferredReturn: '0.00',
    carriedInterest: '0.00',
  } as any);

  const c2 = await Commitment.create({
    fundId: fund.id,
    investorEntityId: inv2.id,
    investorClassId: cls.id,
    commitmentAmount: amt2,
    commitmentDate: new Date('2025-01-01T00:00:00.000Z'),
    status: 'active',
    capitalCalled: '0.00',
    capitalReturned: '0.00',
    unfundedCommitment: amt2,
    preferredReturn: '0.00',
    carriedInterest: '0.00',
  } as any);

  return {
    userId: user.id,
    fundFamilyId: family.id,
    fundId: fund.id,
    investorClassId: cls.id,
    investor1Id: inv1.id,
    investor2Id: inv2.id,
    commitment1Id: c1.id,
    commitment2Id: c2.id,
  };
}
