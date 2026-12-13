import { initializeSecrets } from '../config/config';
import sequelize from '../db/database';
import {
  User,
  FundFamily,
  Fund,
  InvestorClass,
  InvestorEntity,
  Commitment,
  RealEstateProperty,
  HedgeShareClass,
} from '../models';
import { GeneralLedgerService } from '../services/GeneralLedgerService';

export async function runDemoSeed(): Promise<{
  created: Record<string, number>;
  existing: Record<string, number>;
}> {
  const created: Record<string, number> = {};
  const existing: Record<string, number> = {};
  const track = (key: string, wasCreated: boolean) => {
    if (wasCreated) created[key] = (created[key] || 0) + 1;
    else existing[key] = (existing[key] || 0) + 1;
  };

  await initializeSecrets();
  await sequelize.authenticate();

  // Ensure default Chart of Accounts is present
  const glService = new GeneralLedgerService();
  await glService.ensureDefaultAccounts();

  // 1. Admin demo user
  const adminPassword = process.env.DEMO_ADMIN_PASSWORD || 'verify-password-1';
  const [, adminCreated] = await User.findOrCreate({
    where: { email: 'verify@example.com' },
    defaults: {
      email: 'verify@example.com',
      password: adminPassword,
      firstName: 'Verify',
      lastName: 'Admin',
      role: 'admin',
      isActive: true,
      mfaEnabled: false,
    },
  });
  track('users', adminCreated);

  // 2. Fund Family
  const [fundFamily, ffCreated] = await FundFamily.findOrCreate({
    where: { code: 'SCP' },
    defaults: {
      name: 'StratCap Partners',
      code: 'SCP',
      description: 'Multi-strategy institutional investment management platform',
      managementCompany: 'StratCap Management LLC',
      primaryCurrency: 'USD',
      fiscalYearEnd: '12-31',
      status: 'active',
    },
  });
  track('fundFamilies', ffCreated);

  // 3. Multi-strategy master funds
  const [peFund, peCreated] = await Fund.findOrCreate({
    where: { code: 'SC-PE1' },
    defaults: {
      fundFamilyId: fundFamily.id,
      name: 'StratCap PE Fund I',
      code: 'SC-PE1',
      type: 'master',
      assetClass: 'private_equity',
      liquidityStructure: 'closed_end',
      taxStructure: 'partnership',
      vintage: 2024,
      targetSize: '250000000.00',
      hardCap: '300000000.00',
      managementFeeRate: '0.0200',
      carriedInterestRate: '0.2000',
      preferredReturnRate: '0.0800',
      currency: 'USD',
      status: 'investing',
    },
  });
  track('funds', peCreated);

  const [reFund, reCreated] = await Fund.findOrCreate({
    where: { code: 'SC-RE1' },
    defaults: {
      fundFamilyId: fundFamily.id,
      name: 'StratCap Core Real Estate I',
      code: 'SC-RE1',
      type: 'master',
      assetClass: 'real_estate',
      liquidityStructure: 'closed_end',
      taxStructure: 'partnership',
      vintage: 2024,
      targetSize: '150000000.00',
      managementFeeRate: '0.0150',
      carriedInterestRate: '0.2000',
      preferredReturnRate: '0.0800',
      currency: 'USD',
      status: 'investing',
    },
  });
  track('funds', reCreated);

  const [hfFund, hfCreated] = await Fund.findOrCreate({
    where: { code: 'SC-HF1' },
    defaults: {
      fundFamilyId: fundFamily.id,
      name: 'StratCap Alpha Master Fund',
      code: 'SC-HF1',
      type: 'master',
      assetClass: 'hedge_fund',
      liquidityStructure: 'open_end',
      taxStructure: 'partnership',
      vintage: 2025,
      targetSize: '100000000.00',
      managementFeeRate: '0.0200',
      carriedInterestRate: '0.2000',
      preferredReturnRate: '0.0000',
      currency: 'USD',
      status: 'investing',
    },
  });
  track('funds', hfCreated);

  // 4. Default Class A Institutional InvestorClass per fund
  const fundClasses = new Map<number, InvestorClass>();
  for (const fund of [peFund, reFund, hfFund]) {
    const [invClass, classCreated] = await InvestorClass.findOrCreate({
      where: { fundId: fund.id, code: 'CLASS-A' },
      defaults: {
        fundId: fund.id,
        name: 'Class A Institutional',
        code: 'CLASS-A',
        managementFeeRate: fund.managementFeeRate,
        carriedInterestRate: fund.carriedInterestRate,
        preferredReturnRate: fund.preferredReturnRate,
        isDefault: true,
        priority: 1,
      },
    });
    track('investorClasses', classCreated);
    fundClasses.set(fund.id, invClass);
  }

  // 5. Demo LP InvestorEntity & linked LP Portal user
  const [apexInvestor, invCreated] = await InvestorEntity.findOrCreate({
    where: { name: 'Apex Pension Fund' },
    defaults: {
      name: 'Apex Pension Fund',
      legalName: 'Apex State Employees Pension Fund',
      type: 'institution',
      entityType: 'pension_fund',
      domicile: 'US',
      taxResidence: 'US',
      accreditedInvestor: true,
      qualifiedPurchaser: true,
      country: 'United States',
      primaryContact: 'Jordan Ellis',
      primaryEmail: 'lp.demo@example.com',
      kycStatus: 'approved',
      amlStatus: 'approved',
    },
  });
  track('investors', invCreated);

  const lpPassword = process.env.DEMO_LP_PASSWORD || 'lp-demo-password-1';
  const [lpUser, lpUserCreated] = await User.findOrCreate({
    where: { email: 'lp.demo@example.com' },
    defaults: {
      email: 'lp.demo@example.com',
      password: lpPassword,
      firstName: 'Jordan',
      lastName: 'Ellis',
      role: 'viewer',
      isActive: true,
      mfaEnabled: false,
      investorEntityId: apexInvestor.id,
    },
  });
  if (!lpUserCreated && lpUser.investorEntityId !== apexInvestor.id) {
    await lpUser.update({ investorEntityId: apexInvestor.id });
  }
  track('users', lpUserCreated);

  // 6. Active Commitments for Apex Pension Fund in SC-PE1 and SC-RE1
  const peClass = fundClasses.get(peFund.id)!;
  const [, peCommCreated] = await Commitment.findOrCreate({
    where: { fundId: peFund.id, investorEntityId: apexInvestor.id },
    defaults: {
      fundId: peFund.id,
      investorEntityId: apexInvestor.id,
      investorClassId: peClass.id,
      commitmentAmount: '25000000.00',
      commitmentDate: new Date('2024-01-15'),
      status: 'active',
      capitalCalled: '0.00',
      capitalReturned: '0.00',
      unfundedCommitment: '25000000.00',
      preferredReturn: '0.00',
      carriedInterest: '0.00',
    },
  });
  track('commitments', peCommCreated);

  const reClass = fundClasses.get(reFund.id)!;
  const [, reCommCreated] = await Commitment.findOrCreate({
    where: { fundId: reFund.id, investorEntityId: apexInvestor.id },
    defaults: {
      fundId: reFund.id,
      investorEntityId: apexInvestor.id,
      investorClassId: reClass.id,
      commitmentAmount: '15000000.00',
      commitmentDate: new Date('2024-02-01'),
      status: 'active',
      capitalCalled: '0.00',
      capitalReturned: '0.00',
      unfundedCommitment: '15000000.00',
      preferredReturn: '0.00',
      carriedInterest: '0.00',
    },
  });
  track('commitments', reCommCreated);

  // 7. Sample Real Estate Property
  const [, propCreated] = await RealEstateProperty.findOrCreate({
    where: { fundId: reFund.id, code: 'RE-PROP-01' },
    defaults: {
      fundId: reFund.id,
      name: 'Midtown Logistics Park',
      code: 'RE-PROP-01',
      propertyType: 'industrial',
      address: '400 Commerce Way',
      city: 'Dallas',
      state: 'TX',
      country: 'US',
      acquisitionDate: new Date('2024-03-01'),
      status: 'stabilized',
      squareFootage: '420000',
      occupancyRate: '0.9600',
      ownershipPercentage: '1.0000',
      purchasePrice: '48000000.00',
      capexBudget: '2500000.00',
      capexSpent: '1200000.00',
      currentValuation: '54500000.00',
      grossPotentialRent: '4600000.00',
      operatingExpenses: '1150000.00',
      annualNoi: '3450000.00',
      capRate: '0.0633',
    },
  });
  track('realEstateProperties', propCreated);

  // 8. Sample Hedge Fund MAIN Share Class
  const [, hscCreated] = await HedgeShareClass.findOrCreate({
    where: { fundId: hfFund.id, code: 'MAIN' },
    defaults: {
      fundId: hfFund.id,
      name: 'Main Series Class A',
      code: 'MAIN',
      currency: 'USD',
      managementFeeRate: '0.0200',
      performanceFeeRate: '0.2000',
      hurdleRate: '0.0500',
      highWaterMarkEnabled: true,
      lockUpMonths: 12,
      noticePeriodDays: 30,
      investorGatePct: '0.2500',
      fundGatePct: '0.1500',
      sidePocketEligible: true,
      crystallizationFrequency: 'annually',
      initialNavPerShare: '1000.000000',
      currentNavPerShare: '1085.000000',
      totalShares: '50000.000000',
      totalNav: '54250000.00',
      status: 'active',
    },
  });
  track('hedgeShareClasses', hscCreated);

  return { created, existing };
}

if (require.main === module) {
  runDemoSeed()
    .then(async (summary) => {
      console.log('✅ Demo seed completed (idempotent):', JSON.stringify(summary));
      await sequelize.close();
      process.exit(0);
    })
    .catch(async (error) => {
      console.error('❌ Demo seed failed:', error);
      try {
        await sequelize.close();
      } catch {
        // Ignore close error on failure path
      }
      process.exit(1);
    });
}
