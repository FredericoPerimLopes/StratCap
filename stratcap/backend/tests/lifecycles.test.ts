import fs from 'fs';
import path from 'path';
import { LIFECYCLES } from '../src/models/lifecycles';
import { sequelize } from '../src/models';
import { ANY, checkedStatusChange, defineMachine, enforceLifecycles, IllegalTransitionError, Machine } from '../src/utils/stateMachine';
import { renderStatecharts, STATECHARTS_FILE } from '../src/utils/statecharts';

type Invoice = 'draft' | 'sent' | 'paid' | 'void';
const invoice = defineMachine<Invoice>('an invoice', { draft: ['sent', 'void'], sent: ['paid', 'void'], paid: [], void: ANY });

describe('defineMachine', () => {
  it('allows only the changes its table lists', () => {
    expect(invoice.can('draft', 'sent')).toBe(true);
    expect(invoice.can('draft', 'paid')).toBe(false);
    expect(invoice.can('paid', 'draft')).toBe(false);
    expect(() => invoice.assert('sent', 'paid')).not.toThrow();
  });

  it('refuses another change with 409 and says where the record can go', () => {
    expect(() => invoice.assert('draft', 'paid')).toThrow(IllegalTransitionError);
    expect(() => invoice.assert('draft', 'paid')).toThrow('Cannot move an invoice from draft to paid. From draft it can go to: sent, void.');
    expect(() => invoice.assert('paid', 'draft')).toThrow('Cannot move an invoice from paid to draft. paid is final.');
    expect(() => invoice.assert('lost' as Invoice, 'paid')).toThrow('lost is not one of its statuses.');
    expect(new IllegalTransitionError('an invoice', 'paid', 'draft', []).statusCode).toBe(409);
  });

  it('lets a status declared ANY change to every other one, and names the final ones', () => {
    expect(invoice.transitions.void).toEqual(['draft', 'sent', 'paid']);
    expect(invoice.open).toEqual(['void']);
    expect(invoice.terminal).toEqual(['paid']);
  });
});

describe('enforceLifecycles', () => {
  const hooks: Record<string, (...args: any[]) => Promise<void> | void> = {};
  const fakeSequelize = { addHook: (name: string, _label: string, fn: (...args: any[]) => void) => { hooks[name] = fn; } };
  enforceLifecycles(fakeSequelize as any, { Invoice: invoice as unknown as Machine });

  const stored = { status: 'sent' };
  const findOne = jest.fn(async () => stored);
  const record = (from: unknown, to: string, extra: object = {}) => ({
    constructor: { name: 'Invoice', findOne },
    isNewRecord: false,
    changed: (key: string) => key === 'status' && from !== to,
    previous: () => from,
    get: () => to,
    where: () => ({ id: 1 }),
    ...extra,
  });

  it('lets a record make a change its table lists', async () => {
    await expect(hooks.beforeUpdate(record('draft', 'sent'), {})).resolves.toBeUndefined();
    await expect(hooks.beforeUpdate(record('sent', 'sent'), {})).resolves.toBeUndefined();
  });

  it('refuses a change its table does not list, whatever code asks for it', async () => {
    await expect(hooks.beforeUpdate(record('draft', 'paid'), {})).rejects.toThrow('Cannot move an invoice from draft to paid');
    await expect(hooks.beforeUpdate(record('paid', 'draft'), {})).rejects.toThrow('paid is final');
  });

  it('reads the stored status when the record was loaded without it', async () => {
    await expect(hooks.beforeUpdate(record(undefined, 'draft'), { transaction: 't' })).rejects.toThrow('Cannot move an invoice from sent to draft');
    expect(findOne).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 1 }, transaction: 't' }));
    await expect(hooks.beforeUpdate(record(undefined, 'paid'), {})).resolves.toBeUndefined();
  });

  it('leaves a new record and a model without a table alone', async () => {
    await expect(hooks.beforeUpdate(record('draft', 'paid', { isNewRecord: true }), {})).resolves.toBeUndefined();
    await expect(hooks.beforeUpdate(record('draft', 'paid', { constructor: { name: 'Other' } }), {})).resolves.toBeUndefined();
  });

  it('checks a bulk update against every status it would change', async () => {
    const model = (statuses: string[]) => ({ name: 'Invoice', findAll: jest.fn(async () => statuses.map((status) => ({ status }))) });
    const sentOnly = model(['sent']);
    await expect(hooks.beforeBulkUpdate({ model: sentOnly, attributes: { status: 'paid' }, where: { batch: 7 }, transaction: 't' })).resolves.toBeUndefined();
    expect(sentOnly.findAll).toHaveBeenCalledWith(expect.objectContaining({ where: { batch: 7 }, group: ['status'], transaction: 't' }));
    await expect(hooks.beforeBulkUpdate({ model: model(['sent', 'draft', 'paid']), attributes: { status: 'paid' } })).rejects.toThrow('Cannot move an invoice from draft to paid');
    const untouched = model(['draft']);
    await hooks.beforeBulkUpdate({ model: untouched, attributes: { notes: 'x' } });
    expect(untouched.findAll).not.toHaveBeenCalled();
  });
});

describe('the lifecycle tables', () => {
  const modelsWithStatus = Object.values(sequelize.models).filter((model) => 'status' in model.getAttributes());

  it('cover every model that has a status, and nothing else', () => {
    expect(Object.keys(LIFECYCLES).sort()).toEqual(modelsWithStatus.map((model) => model.name).sort());
  });

  it('list exactly the statuses the column accepts', () => {
    const differences: string[] = [];
    for (const model of modelsWithStatus) {
      const values = (model.getAttributes().status.type as { values?: string[] }).values;
      const machine: Machine | undefined = (LIFECYCLES as Record<string, Machine>)[model.name];
      if (!values || !machine) continue;
      if ([...values].sort().join() !== [...machine.states].sort().join()) {
        differences.push(`${model.name}: the column accepts ${values.join(', ')}; the table lists ${machine.states.join(', ')}`);
      }
    }
    expect(differences).toEqual([]);
  });

  it('are drawn in docs/status-lifecycles.md', () => {
    const drawn = fs.existsSync(STATECHARTS_FILE) ? fs.readFileSync(STATECHARTS_FILE, 'utf8') : '';
    if (drawn !== renderStatecharts(LIFECYCLES)) {
      throw new Error('docs/status-lifecycles.md does not match models/lifecycles.ts. Run: npm run statecharts -w backend');
    }
  });
});

describe('the declared rules, on the real models', () => {
  // One wrong write per model with a rule. The hook refuses it before any SQL is sent, so no
  // database is needed; the legal changes are exercised against Postgres by the services' suites.
  const planted: Array<[model: string, from: string, to: string, why: string]> = [
    ['ApprovalRequest', 'rejected', 'executed', 'a rejected request cannot be executed'],
    ['BorrowingBase', 'draft', 'approved', 'a borrowing base is submitted before it is approved'],
    ['Closing', 'completed', 'draft', 'a completed closing cannot be reopened'],
    ['CreditDrawdown', 'pending', 'funded', 'a drawdown is approved before it is funded'],
    ['CreditPaydown', 'cancelled', 'completed', 'a cancelled paydown cannot be completed'],
    ['DistributionAllocation', 'pending', 'paid', 'an allocation is approved before it is paid'],
    ['InvestorBankAccount', 'rejected', 'active', 'a rejected account cannot be activated'],
    ['NotificationQueue', 'sent', 'pending', 'a sent email is not queued again'],
    ['PaymentBatch', 'settled', 'draft', 'a settled batch cannot be reopened'],
    ['PaymentInstruction', 'returned', 'settled', 'a returned payment cannot settle'],
    ['WireChangeRequest', 'rejected', 'activated', 'a rejected wire change cannot take effect'],
  ];

  it('plant one wrong change for every model that has a rule', () => {
    const withRules = Object.entries(LIFECYCLES as Record<string, Machine>).filter(([, m]) => m.open.length === 0).map(([name]) => name);
    const preexisting = ['BankLineApplication', 'FXRevaluationRun', 'FeeCalculation', 'JournalEntry', 'SubscriptionApplication', 'SubscriptionSignature', 'WaterfallCalculation'];
    expect(withRules.filter((name) => !preexisting.includes(name)).sort()).toEqual(planted.map(([name]) => name).sort());
  });

  it.each(planted)('%s: %s to %s is refused (%s)', async (name, from, to) => {
    const model = sequelize.models[name];
    const record = model.build({ id: 1, status: from }, { isNewRecord: false });
    await expect(record.update({ status: to })).rejects.toMatchObject({ name: 'IllegalTransitionError', statusCode: 409, from, to });
  });
});

describe('a raw SQL status change', () => {
  it('is checked against the table before it runs', () => {
    expect(checkedStatusChange(invoice, ['draft', 'sent'], 'void')).toEqual({ fromStatuses: ['draft', 'sent'], toStatus: 'void' });
    expect(checkedStatusChange(invoice, ['sent'], 'sent')).toEqual({ fromStatuses: ['sent'], toStatus: 'sent' });
    expect(() => checkedStatusChange(invoice, ['sent', 'paid'], 'void')).toThrow('Cannot move an invoice from paid to void. paid is final.');
  });

  // The model hooks do not see sequelize.query, so every raw UPDATE that sets a status must take
  // its statuses from checkedStatusChange: `SET status = :toStatus` and `status IN (:fromStatuses)`.
  it('is written only with the checked statuses, everywhere in src', () => {
    const src = path.join(__dirname, '../src');
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return full.endsWith(path.join('db', 'migrations')) ? [] : files(full);
      return /\.(ts|js)$/.test(entry.name) ? [full] : [];
    });
    const offenders: string[] = [];
    let checked = 0;
    for (const file of files(src)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const [sql] of text.matchAll(/`[^`]*`/g)) {
        const set = /\bUPDATE\b[\s\S]*?\bSET\b([\s\S]*?)(?:\bWHERE\b|\bFROM\b|\bRETURNING\b|`$)/i.exec(sql);
        if (!set || !/(?:^|[\s,."])status"?\s*=/i.test(set[1])) continue;
        checked += 1;
        const guarded = /(?:^|[\s,."])status"?\s*=\s*:toStatus\b/i.test(set[1])
          && /\bstatus\s+IN\s*\(:fromStatuses\)/i.test(sql)
          && text.includes('checkedStatusChange');
        if (!guarded) offenders.push(`${path.relative(src, file)}: ${sql.replace(/\s+/g, ' ').slice(0, 100)}`);
      }
    }
    expect(offenders).toEqual([]);
    expect(checked).toBeGreaterThan(0);
  });
});
