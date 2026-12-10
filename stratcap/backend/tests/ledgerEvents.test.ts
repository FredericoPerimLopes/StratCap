import { Decimal } from 'decimal.js';
import { FeeCalculation } from '../src/models';
import { JournalEntry } from '../src/models/JournalEntry';
import * as posting from '../src/services/ledgerPosting';
import { Books, balances, entriesFor, expectBalanced, linesOf, newFund, send, signIn } from './ledgerHelpers';

beforeAll(() => signIn('events'));

const line = (account: string, debit: string, credit: string, investmentId: number | null = null) =>
  ({ account, debit, credit, investorId: null, investmentId });

describe('management fees', () => {
  let books: Books;
  let fee: any;
  beforeAll(async () => {
    books = await newFund();
    fee = await FeeCalculation.create({
      fundId: books.fundId, periodStartDate: new Date('2024-01-01'), periodEndDate: new Date('2024-03-31'),
      calculationDate: new Date('2024-04-02'), feeType: 'management', basis: 'commitments', basisAmount: '1000000',
      feeRate: '0.02', grossFeeAmount: '5000.00', netFeeAmount: '4800.00', status: 'calculated',
    } as any);
  });

  it('posts the expense and the payable when the fee is posted', async () => {
    await send('post', `/fees/calculations/${fee.id}/post`).expect(200);
    const [entry, ...rest] = await entriesFor('fee_calculation', fee.id);
    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({ sourceEvent: 'posted', status: 'posted', entryDate: '2024-03-31', fundId: books.fundId });
    expect(await linesOf(entry.id)).toEqual([
      line('management_fee_expense', '4800.00', '0.00'),
      line('management_fee_payable', '0.00', '4800.00'),
    ]);
    await fee.reload();
    expect((await posting.feePosted(fee)).created).toBe(false);
    expect(await entriesFor('fee_calculation', fee.id)).toHaveLength(1);
  });

  it('posts the payment through feePaid, once', async () => {
    const paid = await posting.feePaid(fee, '2024-04-15');
    expect(paid.created).toBe(true);
    expect(paid.entry).toMatchObject({ sourceEvent: 'paid', entryDate: '2024-04-15' });
    expect(await linesOf(paid.entry!.id)).toEqual([
      line('management_fee_payable', '4800.00', '0.00'),
      line('cash', '0.00', '4800.00'),
    ]);
    expect((await posting.feePaid(fee, '2024-04-16')).created).toBe(false);
    expect((await balances(books.fundId)).net).toEqual({ management_fee_expense: '4800.00', cash: '-4800.00' });
  });

  it('mirrors what was posted when the fee is reversed', async () => {
    const mirrors = await posting.feeReversed(fee);
    expect(mirrors).toHaveLength(2);
    const all = await entriesFor('fee_calculation', fee.id);
    expect(all.map((entry) => entry.status)).toEqual(['reversed', 'reversed', 'posted', 'posted']);
    for (const mirror of mirrors) await expectBalanced(mirror.id);
    expect((await balances(books.fundId)).net).toEqual({});
    expect(await posting.feeReversed(fee)).toHaveLength(0);
  });

  it('mirrors the accrual when a posted fee is reversed through the API', async () => {
    const second: any = await FeeCalculation.create({
      fundId: books.fundId, periodStartDate: new Date('2024-04-01'), periodEndDate: new Date('2024-06-30'),
      calculationDate: new Date('2024-07-02'), feeType: 'management', basis: 'commitments', basisAmount: '1000000',
      feeRate: '0.02', grossFeeAmount: '5000.00', netFeeAmount: '5000.00', status: 'calculated',
    } as any);
    await send('post', `/fees/calculations/${second.id}/post`).expect(200);
    await send('post', `/fees/calculations/${second.id}/reverse`, { reason: 'Wrong basis' }).expect(200);
    const all = await entriesFor('fee_calculation', second.id);
    expect(all.map((entry) => [entry.status, entry.sourceEvent])).toEqual([['reversed', 'posted'], ['posted', `reversal:${all[0].id}`]]);
    expect((await balances(books.fundId)).net).toEqual({});
  });
});

describe('portfolio investments', () => {
  let books: Books;
  let alpha: number;
  let beta: number;
  const invest = (code: string, initialCost: string) => send('post', '/investments', {
    fundId: books.fundId, name: `${code} Co`, code, investmentType: 'equity', investmentDate: '2024-01-10', initialCost,
  });
  beforeAll(async () => { books = await newFund(); });

  it('works out cost relieved and gains from the events', () => {
    const books = posting.investmentBooks('1000', [
      { eventType: 'valuation', amount: '1500', remainingValue: null },
      { eventType: 'realization', amount: '600', remainingValue: '900' },
    ]);
    expect([books.cost.toFixed(2), books.unrealized.toFixed(2), books.realized.toFixed(2)]).toEqual(['600.00', '300.00', '200.00']);
    const gone = posting.investmentBooks('1000', [{ eventType: 'write_off', amount: '0', remainingValue: null }]);
    expect([gone.cost.toFixed(2), gone.unrealized.toFixed(2), gone.realized.toFixed(2)]).toEqual(['0.00', '0.00', '-1000.00']);
  });

  it('posts cost in when an investment is made, and reposts it when the cost is corrected', async () => {
    alpha = (await invest('ALPHA', '400000').expect(201)).body.data.id;
    const [entry] = await entriesFor('investment', alpha);
    expect(entry).toMatchObject({ status: 'posted', entryDate: '2024-01-10', sourceEvent: 'cost:2024-01-10:400000.00' });
    expect(await linesOf(entry.id)).toEqual([
      line('investments_at_cost', '400000.00', '0.00', alpha),
      line('cash', '0.00', '400000.00', alpha),
    ]);

    await send('patch', `/investments/${alpha}`, { name: 'Alpha Holdings' }).expect(200);
    expect(await entriesFor('investment', alpha)).toHaveLength(1);
    await send('patch', `/investments/${alpha}`, { initialCost: '450000' }).expect(200);
    const after = await entriesFor('investment', alpha);
    expect(after.map((row) => row.status)).toEqual(['reversed', 'posted', 'posted']);
    expect((await balances(books.fundId)).net).toEqual({ investments_at_cost: '450000.00', cash: '-450000.00' });
  });

  it('posts unrealized gains and losses on valuations', async () => {
    await send('post', `/investments/${alpha}/valuations`, { date: '2024-06-30', value: '600000' }).expect(201);
    await send('post', `/investments/${alpha}/valuations`, { date: '2024-09-30', value: '550000' }).expect(201);
    const events = await JournalEntry.findAll({ where: { fundId: books.fundId, sourceType: 'investment_event' }, order: [['id', 'ASC']] });
    expect(events).toHaveLength(2);
    expect(await linesOf(events[0].id)).toEqual([
      line('unrealized_appreciation', '150000.00', '0.00', alpha),
      line('unrealized_gain_loss', '0.00', '150000.00', alpha),
    ]);
    expect(await linesOf(events[1].id)).toEqual([
      line('unrealized_gain_loss', '50000.00', '0.00', alpha),
      line('unrealized_appreciation', '0.00', '50000.00', alpha),
    ]);
    expect(events[1]).toMatchObject({ entryDate: '2024-09-30', sourceEvent: 'recorded' });
  });

  it('posts realized gain on a partial and a full exit, and a loss on a write-off', async () => {
    // Half sold: 275,000 of proceeds with 275,000 still held relieves half the 450,000 cost.
    await send('post', `/investments/${alpha}/realizations`, { date: '2024-12-01', proceeds: '275000', remainingValue: '275000' }).expect(201);
    let entries = await JournalEntry.findAll({ where: { fundId: books.fundId, sourceType: 'investment_event' }, order: [['id', 'ASC']] });
    expect(await linesOf(entries[2].id)).toEqual([
      line('cash', '275000.00', '0.00', alpha),
      line('investments_at_cost', '0.00', '225000.00', alpha),
      line('realized_gain_loss', '0.00', '50000.00', alpha),
      line('unrealized_gain_loss', '50000.00', '0.00', alpha),
      line('unrealized_appreciation', '0.00', '50000.00', alpha),
    ]);
    await expectBalanced(entries[2].id);

    await send('post', `/investments/${alpha}/realizations`, { date: '2025-03-01', proceeds: '300000', remainingValue: '0' }).expect(201);
    entries = await JournalEntry.findAll({ where: { fundId: books.fundId, sourceType: 'investment_event' }, order: [['id', 'ASC']] });
    expect(await linesOf(entries[3].id)).toEqual([
      line('cash', '300000.00', '0.00', alpha),
      line('investments_at_cost', '0.00', '225000.00', alpha),
      line('realized_gain_loss', '0.00', '75000.00', alpha),
      line('unrealized_gain_loss', '50000.00', '0.00', alpha),
      line('unrealized_appreciation', '0.00', '50000.00', alpha),
    ]);

    beta = (await invest('BETA', '100000').expect(201)).body.data.id;
    await send('post', `/investments/${beta}/valuations`, { date: '2024-06-30', value: '60000' }).expect(201);
    await send('post', `/investments/${beta}/write-off`, { date: '2024-12-31' }).expect(201);
    const [, writeOff] = await JournalEntry.findAll({ where: { fundId: books.fundId, sourceType: 'investment_event', reference: 'BETA' }, order: [['id', 'ASC']] });
    expect(await linesOf(writeOff.id)).toEqual([
      line('investments_at_cost', '0.00', '100000.00', beta),
      line('realized_gain_loss', '100000.00', '0.00', beta),
      line('unrealized_appreciation', '40000.00', '0.00', beta),
      line('unrealized_gain_loss', '0.00', '40000.00', beta),
    ]);

    // Cash: -450,000 - 100,000 + 275,000 + 300,000. Realized: +50,000 + 75,000 - 100,000.
    const { net, body } = await balances(books.fundId);
    expect(net).toEqual({ cash: '25000.00', realized_gain_loss: '-25000.00' });
    expect(body.balanced).toBe(true);
  });

  it('mirrors the cost entry when an investment with no history is deleted', async () => {
    const gamma = (await invest('GAMMA', '5000').expect(201)).body.data.id;
    await send('delete', `/investments/${gamma}`).expect(200);
    const rows = await entriesFor('investment', gamma);
    expect(rows.map((row) => row.status)).toEqual(['reversed', 'posted']);
    expect((await balances(books.fundId)).net).toEqual({ cash: '25000.00', realized_gain_loss: '-25000.00' });
  });
});

describe('credit facility', () => {
  let books: Books;
  let facilityId: number;
  const dayBefore = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  // 36,500 drawn at 10% accrues exactly 10.00 a day.
  const drawnOn = dayBefore(40);
  const paidOn = dayBefore(10);

  beforeAll(async () => {
    books = await newFund();
    const created = await send('post', '/credit-facilities', {
      fundId: books.fundId, facilityName: 'Sub line', lender: 'First Bank', facilityType: 'subscription_line',
      totalCommitment: '100000', rateType: 'fixed', interestRate: '0.10', effectiveDate: dayBefore(60), maturityDate: '2035-01-01',
    }).expect(201);
    facilityId = created.body.data.id;
  });

  it('posts cash and the loan when a drawdown is funded', async () => {
    const requested = await send('post', '/credit-facilities/drawdowns', { facilityId, drawdownAmount: '36500', purpose: 'Bridge a call' }).expect(201);
    const id = requested.body.data.id;
    await send('post', `/credit-facilities/drawdowns/${id}/approve`, {}).expect(200);
    expect(await entriesFor('credit_drawdown', id)).toHaveLength(0);
    await send('post', `/credit-facilities/drawdowns/${id}/fund`, { fundingDate: drawnOn, fundingReference: 'WIRE-1' }).expect(200);
    const [entry, ...rest] = await entriesFor('credit_drawdown', id);
    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({ sourceEvent: 'funded', entryDate: drawnOn, fundId: books.fundId, reference: 'WIRE-1' });
    expect(await linesOf(entry.id)).toEqual([line('cash', '36500.00', '0.00'), line('credit_facility_payable', '0.00', '36500.00')]);
    expect(entry.metadata).toMatchObject({ facilityId });
  });

  it('accrues interest up to the payment and splits the payment', async () => {
    const initiated = await send('post', '/credit-facilities/paydowns', { facilityId, paydownAmount: '10300', paymentDate: paidOn }).expect(201);
    const id = initiated.body.data.id;
    await send('post', `/credit-facilities/paydowns/${id}/process`, { paymentReference: 'WIRE-2' }).expect(200);

    const [accrual] = await entriesFor('credit_facility', facilityId);
    expect(accrual).toMatchObject({ entryDate: paidOn, sourceEvent: `accrual:${paidOn}:300.00`, status: 'posted' });
    expect(await linesOf(accrual.id)).toEqual([line('interest_expense', '300.00', '0.00'), line('interest_payable', '0.00', '300.00')]);

    const [payment] = await entriesFor('credit_paydown', id);
    expect(payment).toMatchObject({ sourceEvent: 'processed', entryDate: paidOn });
    expect(await linesOf(payment.id)).toEqual([
      line('interest_payable', '300.00', '0.00'),
      line('credit_facility_payable', '10000.00', '0.00'),
      line('cash', '0.00', '10300.00'),
    ]);
    await expectBalanced(payment.id);

    expect((await balances(books.fundId)).net).toEqual({ cash: '26200.00', credit_facility_payable: '-26500.00', interest_expense: '300.00' });
  });

  it('accrues only the interest not yet in the ledger, however often it is asked', async () => {
    const { CreditFacility } = await import('../src/models');
    const facility: any = await CreditFacility.findByPk(facilityId);
    const upTo = dayBefore(0);
    // Ten more days on the 26,500 still drawn.
    const more = new Decimal(26500).times('0.10').times(10).dividedBy(365).toDecimalPlaces(2).toFixed(2);
    const first = await posting.interestAccrued(facility, upTo);
    expect(first.created).toBe(true);
    expect(await linesOf(first.entry!.id)).toEqual([line('interest_expense', more, '0.00'), line('interest_payable', '0.00', more)]);
    expect((await posting.interestAccrued(facility, upTo)).created).toBe(false);
    expect(await entriesFor('credit_facility', facilityId)).toHaveLength(2);
    expect((await balances(books.fundId)).net.interest_payable).toBe(`-${more}`);
  });

  it('accrues through the month end when a period is closed', async () => {
    const other = await newFund();
    const created = await send('post', '/credit-facilities', {
      fundId: other.fundId, facilityName: 'Term loan', lender: 'First Bank', facilityType: 'term_loan',
      totalCommitment: '100000', rateType: 'fixed', interestRate: '0.10', effectiveDate: '2024-01-01', maturityDate: '2035-01-01',
    }).expect(201);
    const requested = await send('post', '/credit-facilities/drawdowns', { facilityId: created.body.data.id, drawdownAmount: '36500', purpose: 'Deal' }).expect(201);
    await send('post', `/credit-facilities/drawdowns/${requested.body.data.id}/approve`, {}).expect(200);
    await send('post', `/credit-facilities/drawdowns/${requested.body.data.id}/fund`, { fundingDate: '2024-01-11' }).expect(200);

    const closed = await send('post', '/general-ledger/periods/close', { fundId: other.fundId, month: '2024-01' }).expect(200);
    expect(closed.body.data.interestAccrualsPosted).toBe(1);
    // 11 January to 31 January inclusive is 21 days at 10.00 a day.
    const [accrual] = await entriesFor('credit_facility', created.body.data.id);
    expect(accrual).toMatchObject({ entryDate: '2024-01-31', sourceEvent: 'accrual:2024-01-31:210.00' });
    expect((await balances(other.fundId, '2024-01-31')).net).toEqual({
      cash: '36500.00', credit_facility_payable: '-36500.00', interest_expense: '210.00', interest_payable: '-210.00',
    });
  });
});
