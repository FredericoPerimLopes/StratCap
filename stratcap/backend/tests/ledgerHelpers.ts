import request from 'supertest';
import app from '../src/app';
import { generateToken } from '../src/middleware/auth';
import { CapitalActivity, Commitment, Fund, FundFamily, InvestorClass, InvestorEntity, User } from '../src/models';
import CapitalAllocation from '../src/models/CapitalAllocation';
import DistributionAllocation from '../src/models/DistributionAllocation';
import { JournalEntry, JournalEntryLineItem } from '../src/models/JournalEntry';
import { GLAccount } from '../src/models/GLAccount';

export interface Books {
  fundId: number;
  owners: Array<{ commitmentId: number; fundId: number; investorEntityId: number; investorClassId: number }>;
}

let serial = 0;
const bearer: Record<string, string> = {};

export async function signIn(tag: string): Promise<void> {
  for (const role of ['admin', 'viewer'] as const) {
    const user: any = await User.create({ email: `${role}@${tag}.test`, password: 'password123', firstName: role, lastName: 'User', role } as any);
    bearer[role] = `Bearer ${generateToken(user)}`;
  }
}

export const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object, as: 'admin' | 'viewer' = 'admin') => {
  const call = request(app)[method](`/api${path}`).set('Authorization', bearer[as]);
  return body ? call.send(body) : call;
};

/** A fund with two investors committed 600,000 and 400,000. */
export async function newFund(): Promise<Books> {
  const n = ++serial;
  const tag = `L${Date.now() % 100000}${n}`;
  const family: any = await FundFamily.create({ name: `Family ${tag}`, code: tag, managementCompany: 'GP' } as any);
  const fund: any = await Fund.create({
    fundFamilyId: family.id, name: `Fund ${tag}`, code: `${tag}F`, type: 'master', vintage: 2024, targetSize: '1000000',
    managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08', currency: 'USD',
  } as any);
  const investorClass: any = await InvestorClass.create({
    fundId: fund.id, name: 'A', code: 'A', managementFeeRate: '0.02', carriedInterestRate: '0.2', preferredReturnRate: '0.08',
  } as any);
  const owners = [];
  for (const [name, commitmentAmount] of [['North', '600000'], ['South', '400000']]) {
    const investor: any = await InvestorEntity.create({ name: `${name} ${tag}`, legalName: `${name} ${tag}`, type: 'institution', domicile: 'US' } as any);
    const commitment: any = await Commitment.create({
      fundId: fund.id, investorEntityId: investor.id, investorClassId: investorClass.id, commitmentAmount, commitmentDate: new Date('2024-01-01'),
    } as any);
    owners.push({ commitmentId: commitment.id, fundId: fund.id, investorEntityId: investor.id, investorClassId: investorClass.id });
  }
  return { fundId: fund.id, owners };
}

/** A draft capital call split between the fund's two investors. */
export async function draftCall(books: Books, eventNumber: string, amounts: [string, string], eventDate = '2024-02-01') {
  const total = Number(amounts[0]) + Number(amounts[1]);
  const activity: any = await CapitalActivity.create({
    fundId: books.fundId, eventType: 'capital_call', eventNumber, eventDate: new Date(eventDate),
    description: 'call', totalAmount: String(total), baseAmount: String(total), status: 'draft',
  } as any);
  const allocations: any[] = [];
  for (const [index, owner] of books.owners.entries()) {
    allocations.push(await CapitalAllocation.create({
      ...owner, capitalActivityId: activity.id, allocationAmount: amounts[index], status: 'pending',
      percentageOfCommitment: '0.1', percentageOfTotal: '0.5', allocationDate: new Date(eventDate), dueDate: new Date('2024-03-01'),
    } as any));
  }
  return { activity, allocations };
}

/** A draft distribution; `net` is what is sent to each investor after withholding. */
export async function draftDistribution(books: Books, eventNumber: string, gross: [string, string], net: [string, string], eventDate = '2024-06-01') {
  const total = Number(gross[0]) + Number(gross[1]);
  const activity: any = await CapitalActivity.create({
    fundId: books.fundId, eventType: 'distribution', eventNumber, eventDate: new Date(eventDate),
    description: 'distribution', totalAmount: String(total), status: 'draft',
  } as any);
  const allocations: any[] = [];
  for (const [index, owner] of books.owners.entries()) {
    allocations.push(await DistributionAllocation.create({
      ...owner, capitalActivityId: activity.id, totalDistribution: gross[index], returnOfCapital: gross[index], gain: '0',
      carriedInterest: '0', managementFees: '0', otherFees: '0', expenses: '0',
      taxWithholding: String(Number(gross[index]) - Number(net[index])), netDistribution: net[index],
      percentageOfTotal: '0.5', distributionDate: new Date(eventDate), status: 'pending',
    } as any));
  }
  return { activity, allocations };
}

export interface LedgerLine { account: string; debit: string; credit: string; investorId: number | null; investmentId: number | null }

/** An entry's lines as [starter account key or number, debit, credit], in line order. */
export async function linesOf(entryId: number): Promise<LedgerLine[]> {
  const lines = await JournalEntryLineItem.findAll({
    where: { journalEntryId: entryId }, include: [{ model: GLAccount, as: 'glAccount' }], order: [['lineNumber', 'ASC']],
  });
  return lines.map((line) => ({
    account: line.glAccount!.systemKey ?? line.glAccount!.accountNumber,
    debit: Number(line.debitAmount).toFixed(2),
    credit: Number(line.creditAmount).toFixed(2),
    investorId: line.investorId ?? null,
    investmentId: line.investmentId ?? null,
  }));
}

export const entriesFor = (sourceType: string, sourceId: number) =>
  JournalEntry.findAll({ where: { sourceType, sourceId: String(sourceId) }, order: [['id', 'ASC']] });

/** Net balance (debits less credits) per starter account key from the fund's trial balance. */
export async function balances(fundId: number, asOf = '2030-12-31'): Promise<{ net: Record<string, string>; body: any }> {
  const response = await send('get', `/general-ledger/trial-balance?fundId=${fundId}&asOfDate=${asOf}`).expect(200);
  const keys = new Map((await GLAccount.findAll({ where: { fundId } })).map((account) => [account.id, account.systemKey ?? account.accountNumber]));
  const net: Record<string, string> = {};
  for (const row of response.body.data.accounts) {
    if (Number(row.netBalance) !== 0) net[keys.get(row.accountId) ?? row.accountNumber] = row.netBalance;
  }
  return { net, body: response.body.data };
}

export async function expectBalanced(entryId: number): Promise<void> {
  const lines = await linesOf(entryId);
  const cents = (field: 'debit' | 'credit') => lines.reduce((sum, line) => sum + Math.round(Number(line[field]) * 100), 0);
  expect(cents('debit')).toBe(cents('credit'));
  expect(cents('debit')).toBeGreaterThan(0);
}
