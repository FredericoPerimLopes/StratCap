import { Commitment, FeeCalculation } from '../src/models';
import { Books, balances, draftCall, entriesFor, expectBalanced, linesOf, newFund, send, signIn } from './ledgerHelpers';

// A fund with 600,000 and 400,000 committed. The quarter to 2024-03-31 is 91 days, so its fee on
// commitments is 1,000,000 × 0.02 × 91 / 365 = 4,986.30, which is 2,991.78 and 1,994.52 by investor.
beforeAll(() => signIn('feespaid'));

const line = (account: string, debit: string, credit: string) => ({ account, debit, credit, investorId: null, investmentId: null });
const QUARTER = { periodStartDate: '2024-01-01', periodEndDate: '2024-03-31', basisType: 'commitments' };
const paymentEntry = [line('management_fee_payable', '4986.30', '0.00'), line('cash', '0.00', '4986.30')];

const postedFee = async (fundId: number): Promise<number> => {
  const calculated = await send('post', `/fees/funds/${fundId}/management-fees/calculate`, QUARTER).expect(200);
  const id = calculated.body.data.calculationId as number;
  await send('post', `/fees/calculations/${id}/post`).expect(200);
  return id;
};

describe('a fee paid from fund cash', () => {
  let books: Books;
  let feeId: number;
  beforeAll(async () => {
    books = await newFund();
    feeId = await postedFee(books.fundId);
  });

  it('posts one payment entry, and repeating the request adds none', async () => {
    const marked = await send('post', `/fees/calculations/${feeId}/mark-paid`, { paidDate: '2024-04-15', reference: 'WIRE-1' }).expect(200);
    expect(marked.body.data).toMatchObject({ status: 'paid', metadata: { payment: { method: 'fund_cash', reference: 'WIRE-1' } } });
    const entries = await entriesFor('fee_calculation', feeId);
    expect(entries.map((entry) => [entry.sourceEvent, entry.status, entry.entryDate])).toEqual([
      ['posted', 'posted', '2024-03-31'],
      ['paid', 'posted', '2024-04-15'],
    ]);
    expect(await linesOf(entries[1].id)).toEqual(paymentEntry);
    await expectBalanced(entries[1].id);

    await send('post', `/fees/calculations/${feeId}/mark-paid`, { paidDate: '2024-04-16', reference: 'WIRE-1' }).expect(409);
    expect(await entriesFor('fee_calculation', feeId)).toHaveLength(2);
    // The expense stands, the payable is settled and the cash has left the fund.
    const { net, body } = await balances(books.fundId);
    expect(net).toEqual({ management_fee_expense: '4986.30', cash: '-4986.30' });
    expect(body.balanced).toBe(true);
  });
});

describe('a fee marked paid in a closed period', () => {
  let books: Books;
  let feeId: number;
  beforeAll(async () => {
    books = await newFund();
    feeId = await postedFee(books.fundId);
  });

  it('is refused whole: no entry is written and the fee stays posted', async () => {
    await send('post', '/general-ledger/periods/close', { fundId: books.fundId, month: '2024-04' }).expect(200);
    const refused = await send('post', `/fees/calculations/${feeId}/mark-paid`, { paidDate: '2024-04-15', reference: 'WIRE-2' }).expect(409);
    expect(refused.body.message).toMatch(/books are closed through 2024-04-30/);
    expect(await FeeCalculation.findByPk(feeId)).toMatchObject({ status: 'posted', paidAt: null });
    expect(await entriesFor('fee_calculation', feeId)).toHaveLength(1);

    // A date in the open month after it goes through.
    const paid = await send('post', `/fees/calculations/${feeId}/mark-paid`, { paidDate: '2024-05-05', reference: 'WIRE-2' }).expect(200);
    expect(paid.body.data).toMatchObject({ status: 'paid' });
    expect((await entriesFor('fee_calculation', feeId)).map((entry) => entry.entryDate)).toEqual(['2024-03-31', '2024-05-05']);
  });
});

describe('a fee paid through a capital call', () => {
  let books: Books;
  let feeId: number;
  beforeAll(async () => {
    books = await newFund();
    feeId = await postedFee(books.fundId);
    // The helper enters commitments without their unfunded amount, which the API sets to the commitment.
    for (const owner of books.owners) {
      await Commitment.update({ unfundedCommitment: (await Commitment.findByPk(owner.commitmentId))!.commitmentAmount }, { where: { id: owner.commitmentId } });
    }
  });

  it('posts one payment entry dated the last payment, once every investor has paid', async () => {
    // The call is 50,000 from North and 30,000 from South; the fee's shares are added apart from that.
    const { activity, allocations } = await draftCall(books, 'CC-FEE', ['50000', '30000']);
    const billed = await send('post', `/fees/calculations/${feeId}/bill`, { capitalActivityId: activity.id }).expect(200);
    expect(billed.body.data.calculation).toMatchObject({ status: 'billed', capitalActivityId: activity.id });
    await send('put', `/capital-activities/${activity.id}/approve`).expect(200);

    const pay = (id: number, amountReceived: string, paidDate: string) =>
      send('put', `/capital-allocations/${id}/payment`, { amountReceived, paidDate }).expect(200);
    await pay(allocations[0].id, '52991.78', '2024-04-10');
    expect(await FeeCalculation.findByPk(feeId)).toMatchObject({ status: 'billed', paidAt: null });
    expect(await entriesFor('fee_calculation', feeId)).toHaveLength(1);

    await pay(allocations[1].id, '31994.52', '2024-04-12');
    expect(await FeeCalculation.findByPk(feeId)).toMatchObject({
      status: 'paid', paidAt: new Date('2024-04-12'), metadata: { payment: { method: 'capital_call', paidDate: '2024-04-12' } },
    });
    const entries = await entriesFor('fee_calculation', feeId);
    expect(entries.map((entry) => [entry.sourceEvent, entry.entryDate])).toEqual([['posted', '2024-03-31'], ['paid', '2024-04-12']]);
    expect(await linesOf(entries[1].id)).toEqual(paymentEntry);

    // Cash 84,986.30 in and 4,986.30 out to the manager; the call credited contributions, the fee is expensed.
    const { net, body } = await balances(books.fundId);
    expect(net).toEqual({ cash: '80000.00', contributions: '-84986.30', management_fee_expense: '4986.30' });
    expect(body.balanced).toBe(true);
  });
});
