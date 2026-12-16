import { Decimal } from 'decimal.js';
import sequelize from '../src/db/database';
import '../src/models';
import FXRate from '../src/models/FXRate';
import FXFeedRun from '../src/models/FXFeedRun';
import FXRevaluationRun from '../src/models/FXRevaluationRun';
import Fund from '../src/models/Fund';
import {
  deriveCrossRates,
  FxFeedValidationError,
  parseEcbXml,
  parseOxrJson,
} from '../src/services/fx/providers';
import { decideFeedUpsert, FxFeedService } from '../src/services/fx/FxFeedService';
import {
  buildRevaluationJournalLines,
  computeRevaluation,
  isMonetaryAccount,
  nextDay,
  pickClosingRate,
  BalanceBucket,
} from '../src/services/fx/fxRevaluationMath';
import { FxRevaluationService } from '../src/services/fx/FxRevaluationService';
import { FxFeedConfig } from '../src/services/fx/fxFeedConfig';
import { FXService } from '../src/services/FXService';

// Recorded shape of https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml (trimmed to 12 currencies).
const ECB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <gesmes:subject>Reference rates</gesmes:subject>
  <gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender>
  <Cube>
    <Cube time='2026-12-11'>
      <Cube currency='USD' rate='1.0510'/>
      <Cube currency='JPY' rate='161.50'/>
      <Cube currency='BGN' rate='1.9558'/>
      <Cube currency='CZK' rate='25.120'/>
      <Cube currency='DKK' rate='7.4600'/>
      <Cube currency='GBP' rate='0.83020'/>
      <Cube currency='HUF' rate='410.55'/>
      <Cube currency='PLN' rate='4.2650'/>
      <Cube currency='SEK' rate='11.4950'/>
      <Cube currency='CHF' rate='0.9310'/>
      <Cube currency='CAD' rate='1.4875'/>
      <Cube currency='AUD' rate='1.6120'/>
    </Cube>
  </Cube>
</gesmes:Envelope>`;

// Saturday after the 2026-12-11 (Friday) fixing: the feed date must stay 2026-12-11.
const NOW = new Date('2026-12-12T09:00:00Z');
const CTX = { now: NOW, maxRateAgeDays: 7 };

const mutate = (from: string, to: string) => ECB_XML.replace(from, to);

describe('P6 FX feeds and period-end revaluation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('ECB provider parsing and triangulation', () => {
    it('parses the EUR-based snapshot and keeps the publication date, not the fetch date', () => {
      const snap = parseEcbXml(ECB_XML, CTX);
      expect(snap.provider).toBe('ecb');
      expect(snap.anchorCurrency).toBe('EUR');
      expect(snap.rateDate).toBe('2026-12-11');
      expect(Object.keys(snap.rates)).toHaveLength(12);
      expect(snap.rates.USD.toString()).toBe('1.051');
      expect(snap.rates.GBP.equals(new Decimal('0.83020'))).toBe(true);
    });

    it('triangulates cross rates through EUR at 8 decimals, half-up', () => {
      const snap = parseEcbXml(ECB_XML, CTX);
      const derived = deriveCrossRates(snap, ['EUR', 'USD', 'GBP'], ['USD', 'EUR', 'GBP', 'JPY']);
      const rate = (b: string, q: string) => derived.find(d => d.baseCurrency === b && d.quoteCurrency === q)?.rate;
      expect(rate('EUR', 'USD')).toBe('1.05100000');
      expect(rate('USD', 'EUR')).toBe('0.95147479');
      expect(rate('USD', 'GBP')).toBe('0.78991437');
      expect(rate('GBP', 'USD')).toBe('1.26596001');
      expect(rate('GBP', 'JPY')).toBe('194.53143821');
      expect(derived.some(d => d.baseCurrency === d.quoteCurrency)).toBe(false);
      expect(derived).toHaveLength(9);
    });

    it('refuses to derive pairs for a currency the feed does not publish', () => {
      const snap = parseEcbXml(ECB_XML, CTX);
      expect(() => deriveCrossRates(snap, ['USD'], ['EUR', 'RUB'])).toThrow(/RUB/);
    });

    it.each([
      ['non-numeric rate', mutate("rate='1.0510'", "rate='abc'")],
      ['negative rate', mutate("rate='1.0510'", "rate='-1.0510'")],
      ['zero rate', mutate("rate='0.83020'", "rate='0'")],
      ['missing rate attribute', mutate("<Cube currency='USD' rate='1.0510'/>", "<Cube currency='USD'/>")],
      ['bad currency code', mutate("currency='CAD'", "currency='C4D'")],
      ['duplicate currency', mutate("<Cube currency='AUD' rate='1.6120'/>", "<Cube currency='USD' rate='1.0600'/>")],
      ['expected currency missing', mutate("<Cube currency='USD' rate='1.0510'/>", '')],
      ['two days in a daily feed', mutate("</Cube>\n  </Cube>", "</Cube>\n    <Cube time='2026-12-10'><Cube currency='USD' rate='1.05'/></Cube>\n  </Cube>")],
      ['malformed date', mutate("time='2026-12-11'", "time='11/12/2026'")],
      ['impossible date', mutate("time='2026-12-11'", "time='2026-02-30'")],
      ['future date', mutate("time='2026-12-11'", "time='2026-12-20'")],
      ['stale date', mutate("time='2026-12-11'", "time='2026-11-01'")],
      ['HTML error page', '<html><body>Service unavailable</body></html>'],
    ])('rejects the whole batch on %s', (_label, xml) => {
      expect(() => parseEcbXml(xml, CTX)).toThrow(FxFeedValidationError);
    });
  });

  describe('Open Exchange Rates provider parsing', () => {
    const rates: Record<string, number> = { USD: 1, EUR: 0.9515, GBP: 0.7899, JPY: 153.66, CHF: 0.8858 };
    for (let i = 0; i < 20; i++) rates[`X${String.fromCharCode(65 + i)}A`] = 1 + i / 10;
    const payload = { timestamp: Date.parse('2026-12-11T22:00:00Z') / 1000, base: 'USD', rates };

    it('parses a USD-based snapshot dated by its timestamp', () => {
      const snap = parseOxrJson(JSON.stringify(payload), CTX);
      expect(snap.anchorCurrency).toBe('USD');
      expect(snap.rateDate).toBe('2026-12-11');
      expect(snap.rates.EUR.toString()).toBe('0.9515');
      expect(snap.rates.USD).toBeUndefined();
      const derived = deriveCrossRates(snap, ['EUR'], ['USD']);
      expect(derived[0].rate).toBe(new Decimal(1).div('0.9515').toDecimalPlaces(8).toFixed(8));
    });

    it('rejects error payloads, non-USD base and non-numeric rates', () => {
      expect(() => parseOxrJson('{"error":true,"message":"invalid_app_id"}', CTX)).toThrow(FxFeedValidationError);
      expect(() => parseOxrJson(JSON.stringify({ ...payload, base: 'EUR' }), CTX)).toThrow(/base/);
      expect(() => parseOxrJson(JSON.stringify({ ...payload, rates: { ...rates, GBP: null } }), CTX)).toThrow(FxFeedValidationError);
      expect(() => parseOxrJson('not json', CTX)).toThrow(FxFeedValidationError);
    });
  });

  describe('Manual vs feed precedence and ingestion', () => {
    it('never overwrites manual or other-source rows and skips unchanged ones', () => {
      expect(decideFeedUpsert(null, 'ecb', '1.05')).toBe('insert');
      expect(decideFeedUpsert({ rate: '1.09000000', source: 'manual' }, 'ecb', '1.05100000')).toBe('protected');
      expect(decideFeedUpsert({ rate: '1.09000000', source: 'demo-seed' }, 'ecb', '1.05100000')).toBe('protected');
      expect(decideFeedUpsert({ rate: '1.09000000', source: 'openexchangerates' }, 'ecb', '1.05100000')).toBe('protected');
      expect(decideFeedUpsert({ rate: '1.05100000', source: 'ecb' }, 'ecb', '1.051')).toBe('unchanged');
      expect(decideFeedUpsert({ rate: '1.05000000', source: 'ecb' }, 'ecb', '1.05100000')).toBe('update');
    });

    it('ingests inserts/updates and counts protected + unchanged pairs', async () => {
      const ecbUpdate = jest.fn();
      jest.spyOn(FXRate, 'findAll').mockResolvedValue([
        { baseCurrency: 'EUR', quoteCurrency: 'USD', rate: '1.09000000', source: 'manual' },
        { baseCurrency: 'EUR', quoteCurrency: 'GBP', rate: '0.83020000', source: 'ecb' },
        { baseCurrency: 'USD', quoteCurrency: 'EUR', rate: '0.90000000', source: 'ecb', update: ecbUpdate },
      ] as any);
      const create = jest.spyOn(FXRate, 'create').mockResolvedValue({} as any);
      const service = new FxFeedService();
      const derived = deriveCrossRates(parseEcbXml(ECB_XML, CTX), ['EUR', 'USD'], ['USD', 'EUR', 'GBP']);
      const counts = await service.ingestRates(derived, 'ecb', '2026-12-11', 7, {} as any);
      // EUR/USD manual (protected), EUR/GBP same (unchanged), USD/EUR changed (update), USD/GBP new (insert)
      expect(counts).toMatchObject({ insertedCount: 1, updatedCount: 1, unchangedCount: 1, protectedCount: 1 });
      expect(counts.protectedPairs).toEqual(['EUR/USD (manual)']);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ baseCurrency: 'USD', quoteCurrency: 'GBP', source: 'ecb', rateType: 'spot', effectiveDate: '2026-12-11', feedRunId: 7 }),
        expect.anything()
      );
      expect(ecbUpdate).toHaveBeenCalledWith({ rate: '0.95147479', feedRunId: 7 }, expect.anything());
    });

    it('rejects manual rates that claim a feed source', async () => {
      await expect(new FXService().upsertRate({
        baseCurrency: 'EUR', quoteCurrency: 'USD', rate: '1.1', effectiveDate: '2026-12-11', source: 'ecb',
      })).rejects.toThrow(/reserved/);
    });
  });

  describe('Feed sync orchestration (lock, failure recording)', () => {
    const config: FxFeedConfig = {
      enabled: true, provider: 'ecb', intervalMinutes: 60, currencies: ['USD', 'EUR', 'GBP'], baseCurrencies: ['EUR', 'USD'],
      timeoutMs: 1000, maxRateAgeDays: 7, ecbUrl: 'http://127.0.0.1:1/never', oxrUrl: 'http://127.0.0.1:1/never', oxrAppId: null,
    };
    const fakeTx = () => ({ commit: jest.fn(), rollback: jest.fn() });

    it('skips without recording a run when another replica holds the advisory lock', async () => {
      const t = fakeTx();
      jest.spyOn(sequelize, 'transaction').mockResolvedValue(t as any);
      jest.spyOn(sequelize, 'query').mockResolvedValue([{ locked: false }] as any);
      const runCreate = jest.spyOn(FXFeedRun, 'create');
      const result = await new FxFeedService(() => config).syncNow({ now: NOW });
      expect(result.status).toBe('skipped');
      expect(runCreate).not.toHaveBeenCalled();
      expect(t.rollback).toHaveBeenCalledTimes(1);
    });

    it('records a failed run and stores nothing when the payload is malformed', async () => {
      const t = fakeTx();
      jest.spyOn(sequelize, 'transaction').mockResolvedValue(t as any);
      jest.spyOn(sequelize, 'query').mockResolvedValue([{ locked: true }] as any);
      const runUpdate = jest.fn();
      jest.spyOn(FXFeedRun, 'create').mockResolvedValue({ id: 3, details: {}, update: runUpdate } as any);
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(mutate("rate='1.0510'", "rate='NaN'"), { status: 200 }));
      const rateCreate = jest.spyOn(FXRate, 'create');
      const result = await new FxFeedService(() => config).syncNow({ now: NOW });
      expect(result.status).toBe('failed');
      expect(rateCreate).not.toHaveBeenCalled();
      expect(t.rollback).toHaveBeenCalledTimes(1);
      expect(t.commit).not.toHaveBeenCalled();
      expect(runUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', error: expect.stringMatching(/USD/) }));
    });

    it('records network failures as failed runs instead of throwing', async () => {
      jest.spyOn(sequelize, 'transaction').mockResolvedValue(fakeTx() as any);
      jest.spyOn(sequelize, 'query').mockResolvedValue([{ locked: true }] as any);
      const runUpdate = jest.fn();
      jest.spyOn(FXFeedRun, 'create').mockResolvedValue({ id: 4, details: {}, update: runUpdate } as any);
      jest.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
      const result = await new FxFeedService(() => config).syncNow({ now: NOW });
      expect(result.status).toBe('failed');
      expect(result.reason).toMatch(/ENOTFOUND/);
      expect(runUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
    });
  });

  describe('Revaluation arithmetic', () => {
    const bucket = (over: Partial<BalanceBucket>): BalanceBucket => ({
      accountId: 1, accountNumber: '1000', accountName: 'Cash', accountType: 'asset', category: 'current_assets',
      currency: 'EUR', foreignBalance: '0', carryingAmount: '0', ...over,
    });
    const rate = (r: string, effectiveDate = '2025-12-31') => ({ rate: r, effectiveDate, source: 'ecb', rateType: 'spot', inverted: false });
    const opts = { functionalCurrency: 'USD', periodEndDate: '2025-12-31', maxRateAgeDays: 5 };
    const sumSide = (lines: { debitAmount: string; creditAmount: string }[], side: 'debitAmount' | 'creditAmount') =>
      lines.reduce((s, l) => s.plus(l[side]), new Decimal(0)).toFixed(2);

    it('classifies monetary vs non-monetary accounts with a metadata override', () => {
      expect(isMonetaryAccount({ accountType: 'asset', category: 'current_assets' })).toBe(true);
      expect(isMonetaryAccount({ accountType: 'liability', category: 'non_current_liabilities' })).toBe(true);
      expect(isMonetaryAccount({ accountType: 'asset', category: 'non_current_assets' })).toBe(false);
      expect(isMonetaryAccount({ accountType: 'equity', category: 'equity' })).toBe(false);
      expect(isMonetaryAccount({ accountType: 'asset', category: 'non_current_assets', metadata: { fxMonetary: true } })).toBe(true);
      expect(isMonetaryAccount({ accountType: 'asset', category: 'current_assets', metadata: { fxMonetary: false } })).toBe(false);
    });

    it('computes gain and loss on assets and liabilities and builds a balanced entry', () => {
      const buckets = [
        bucket({ currency: 'EUR', foreignBalance: '1000000', carryingAmount: '1080000' }), // asset gain +10,000
        bucket({ accountId: 2, accountNumber: '1100', currency: 'GBP', foreignBalance: '50000', carryingAmount: '64000' }), // asset loss -500
        bucket({ accountId: 3, accountNumber: '2200', accountType: 'liability', category: 'current_liabilities', currency: 'GBP', foreignBalance: '-200000', carryingAmount: '-250000' }), // liability loss -4,000
        bucket({ accountId: 4, accountNumber: '2100', accountType: 'liability', category: 'current_liabilities', currency: 'EUR', foreignBalance: '-300000', carryingAmount: '-333000' }), // liability gain +3,000
      ];
      const result = computeRevaluation(buckets, { EUR: rate('1.10'), GBP: rate('1.27') }, opts);
      expect(result.lines.map(l => l.gainLoss)).toEqual(['20000.00', '-500.00', '-4000.00', '3000.00']);
      expect(result.lines[0].remeasuredAmount).toBe('1100000.00');
      expect(result.lines[2].remeasuredAmount).toBe('-254000.00');
      expect(result.totalGain).toBe('23000.00');
      expect(result.totalLoss).toBe('4500.00');
      expect(result.netGainLoss).toBe('18500.00');
      expect(result.canPost).toBe(true);

      const lines = buildRevaluationJournalLines(result.lines, { gainAccountId: 49, lossAccountId: 59 }, 11);
      expect(sumSide(lines, 'debitAmount')).toBe(sumSide(lines, 'creditAmount'));
      expect(lines.find(l => l.glAccountId === 1)).toMatchObject({ debitAmount: '20000.00', creditAmount: '0', metadata: { fxRevaluationCurrency: 'EUR' } });
      expect(lines.find(l => l.glAccountId === 3)).toMatchObject({ debitAmount: '0', creditAmount: '4000.00' });
      expect(lines.find(l => l.glAccountId === 4)).toMatchObject({ debitAmount: '3000.00', creditAmount: '0' });
      expect(lines.filter(l => l.glAccountId === 49).map(l => l.creditAmount)).toEqual(['23000.00']);
      expect(lines.filter(l => l.glAccountId === 59).map(l => l.debitAmount)).toEqual(['4500.00']);
    });

    it('liability gain when the foreign currency weakens', () => {
      const result = computeRevaluation(
        [bucket({ accountType: 'liability', category: 'current_liabilities', currency: 'GBP', foreignBalance: '-200000', carryingAmount: '-250000' })],
        { GBP: rate('1.20') }, opts
      );
      expect(result.lines[0].gainLoss).toBe('10000.00');
      expect(result.totalGain).toBe('10000.00');
    });

    it('rounds each bucket half-up to the cent and still balances', () => {
      const buckets = [
        bucket({ foreignBalance: '333.3333', carryingAmount: '361.6667' }),
        bucket({ accountId: 2, foreignBalance: '0.0050', carryingAmount: '0.0049' }),
        bucket({ accountId: 3, accountType: 'liability', category: 'current_liabilities', foreignBalance: '-777.7777', carryingAmount: '-840.0049' }),
      ];
      const result = computeRevaluation(buckets, { EUR: rate('1.08765432') }, opts);
      // 333.3333 * 1.08765432 = 362.55... -> 362.55; carrying 361.67 -> +0.88
      expect(result.lines[0]).toMatchObject({ remeasuredAmount: '362.55', carryingAmount: '361.67', gainLoss: '0.88' });
      expect(result.lines[1]).toMatchObject({ remeasuredAmount: '0.01', carryingAmount: '0.00', gainLoss: '0.01' });
      expect(result.lines[2]).toMatchObject({ remeasuredAmount: '-845.95', carryingAmount: '-840.00', gainLoss: '-5.95' });
      const lines = buildRevaluationJournalLines(result.lines, { gainAccountId: 49, lossAccountId: 59 }, 1);
      expect(sumSide(lines, 'debitAmount')).toBe(sumSide(lines, 'creditAmount'));
      expect(sumSide(lines, 'debitAmount')).toBe('6.84');
    });

    it('flags missing and stale closing rates and refuses to post', () => {
      const buckets = [bucket({ currency: 'EUR', foreignBalance: '10' }), bucket({ accountId: 2, currency: 'GBP', foreignBalance: '10' })];
      const result = computeRevaluation(buckets, { EUR: rate('1.1', '2025-12-20'), GBP: null }, opts);
      expect(result.canPost).toBe(false);
      expect(result.missingPairs).toEqual(['GBP/USD']);
      expect(result.stalePairs[0]).toMatch(/EUR\/USD .*2025-12-20.*11 days/);
      expect(buildRevaluationJournalLines(result.lines, { gainAccountId: 49, lossAccountId: 59 }, 1)).toEqual([]);
    });

    it('picks the latest rate, closing over spot on the same date, and inverts when needed', () => {
      const rows = [
        { baseCurrency: 'EUR', quoteCurrency: 'USD', rate: '1.05', rateType: 'spot', effectiveDate: '2025-12-31', source: 'ecb' },
        { baseCurrency: 'EUR', quoteCurrency: 'USD', rate: '1.09', rateType: 'closing', effectiveDate: '2025-12-31', source: 'manual' },
        { baseCurrency: 'EUR', quoteCurrency: 'USD', rate: '1.20', rateType: 'closing', effectiveDate: '2025-12-01', source: 'manual' },
      ];
      expect(pickClosingRate(rows, 'EUR', 'USD')).toMatchObject({ rate: '1.09000000', rateType: 'closing', source: 'manual' });
      expect(pickClosingRate(rows.slice(0, 1).concat(rows[2]), 'EUR', 'USD')).toMatchObject({ rate: '1.05000000', rateType: 'spot' });
      expect(pickClosingRate([{ ...rows[0], baseCurrency: 'USD', quoteCurrency: 'GBP', rate: '0.8' }], 'GBP', 'USD'))
        .toMatchObject({ rate: '1.25000000', inverted: true });
      expect(pickClosingRate([], 'GBP', 'USD')).toBeNull();
      expect(nextDay('2025-12-31')).toBe('2026-01-01');
      expect(nextDay('2028-02-28')).toBe('2028-02-29');
    });
  });

  describe('Revaluation post / reverse guards', () => {
    const fakeTx = { LOCK: { UPDATE: 'UPDATE' } };
    beforeEach(() => {
      jest.spyOn(sequelize, 'transaction').mockImplementation((async (cb: any) => cb(fakeTx)) as any);
      jest.spyOn(sequelize, 'query').mockResolvedValue([] as any);
    });

    const previewBase = {
      fundId: 1, functionalCurrency: 'USD', periodEndDate: '2025-12-31', maxRateAgeDays: 5,
      totalGain: '10000.00', totalLoss: '0.00', netGainLoss: '10000.00', stalePairs: [] as string[], missingPairs: [] as string[],
      lines: [{ status: 'ok', gainLoss: '10000.00' }], existingRunId: null as number | null,
    };

    it('refuses a second post for the same fund and period end', async () => {
      const service = new FxRevaluationService();
      jest.spyOn(service, 'preview').mockResolvedValue({ ...previewBase, existingRunId: 9 } as any);
      const create = jest.spyOn(FXRevaluationRun, 'create');
      await expect(service.post(1, '2025-12-31', { userId: 1 })).rejects.toMatchObject({ statusCode: 409 });
      expect(create).not.toHaveBeenCalled();
    });

    it('refuses to post with a missing closing rate and names the pair', async () => {
      const service = new FxRevaluationService();
      jest.spyOn(service, 'preview').mockResolvedValue({ ...previewBase, missingPairs: ['GBP/USD'] } as any);
      await expect(service.post(1, '2025-12-31', { userId: 1 })).rejects.toThrow(/GBP\/USD/);
    });

    it('posts one entry, then auto-reverses it on the first day of the next period', async () => {
      const service = new FxRevaluationService();
      const gl = (service as any).gl;
      jest.spyOn(service, 'preview').mockResolvedValue({
        ...previewBase,
        lines: [{ accountId: 1, accountNumber: '1000', currency: 'EUR', status: 'ok', gainLoss: '10000.00', closingRate: '1.09' }],
      } as any);
      jest.spyOn(gl, 'ensureDefaultAccounts').mockResolvedValue({ UNREALIZED_FX_GAIN: { id: 49 }, UNREALIZED_FX_LOSS: { id: 59 } });
      const runUpdate = jest.fn();
      jest.spyOn(FXRevaluationRun, 'create').mockResolvedValue({ id: 5, update: runUpdate } as any);
      const createJe = jest.spyOn(gl, 'createJournalEntry').mockResolvedValue({ id: 100 });
      jest.spyOn(gl, 'postJournalEntry').mockResolvedValue({ id: 100 });
      const reverseJe = jest.spyOn(gl, 'reverseJournalEntry').mockResolvedValue({ id: 101 });
      jest.spyOn(service, 'getRun').mockResolvedValue({ id: 5 } as any);

      await service.post(1, '2025-12-31', { userId: 1, autoReverse: true });
      const request = createJe.mock.calls[0][0] as any;
      expect(request.sourceId).toBe('fx-revaluation:5');
      expect(request.currency).toBe('USD');
      expect(request.lineItems).toHaveLength(2);
      const reverseArgs = reverseJe.mock.calls[0] as any[];
      expect(reverseArgs[4].entryDate.toISOString().slice(0, 10)).toBe('2026-01-01');
      expect(runUpdate).toHaveBeenCalledWith({ journalEntryId: 100, reversalJournalEntryId: 101, reversalDate: '2026-01-01' }, expect.anything());
    });

    it('reverses a posted run at period end and refuses a run already reversed or auto-reversed', async () => {
      const service = new FxRevaluationService();
      const gl = (service as any).gl;
      const runUpdate = jest.fn();
      const posted = { id: 5, fundId: 1, periodEndDate: '2025-12-31', status: 'posted', journalEntryId: 100, reversalJournalEntryId: null, update: runUpdate };
      jest.spyOn(FXRevaluationRun, 'findByPk').mockResolvedValue(posted as any);
      const reverseJe = jest.spyOn(gl, 'reverseJournalEntry').mockResolvedValue({ id: 102 });
      jest.spyOn(service, 'getRun').mockResolvedValue({ id: 5, status: 'reversed' } as any);
      await service.reverse(5, { userId: 1, reason: 'rate correction' });
      expect((reverseJe.mock.calls[0] as any[])[4].entryDate.toISOString().slice(0, 10)).toBe('2025-12-31');
      expect(runUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: 'reversed', reversalJournalEntryId: 102 }), expect.anything());

      jest.spyOn(FXRevaluationRun, 'findByPk').mockResolvedValue({ ...posted, status: 'reversed' } as any);
      await expect(service.reverse(5, { userId: 1 })).rejects.toMatchObject({ statusCode: 409 });
      jest.spyOn(FXRevaluationRun, 'findByPk').mockResolvedValue({ ...posted, reversalJournalEntryId: 7, reversalDate: '2026-01-01' } as any);
      await expect(service.reverse(5, { userId: 1 })).rejects.toThrow(/auto-reversed/);
    });

    it('validates fund and period end input', async () => {
      const service = new FxRevaluationService();
      await expect(service.preview(1, '2025-13-01')).rejects.toMatchObject({ statusCode: 400 });
      jest.spyOn(Fund, 'findByPk').mockResolvedValue(null);
      await expect(service.preview(1, '2025-12-31')).rejects.toMatchObject({ statusCode: 404 });
    });
  });
});

describe('P6 FX and automated postings go through the journal entry posting policy', () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { approvalService } = require('../src/services/governance');
  const { policyKeyFor } = require('../src/services/governance/approvalService');
  const { registerFxExecutors } = require('../src/services/governance/fxActions');
  const fxController = require('../src/controllers/FXController').default;
  const fxService = require('../src/services/fx/FxRevaluationService').default;
  const { GeneralLedgerController } = require('../src/controllers/generalLedgerController');
  const { GeneralLedgerService } = require('../src/services/GeneralLedgerService');
  const { JournalEntry } = require('../src/models/JournalEntry');
  /* eslint-enable @typescript-eslint/no-var-requires */
  const enabled = { actionType: 'journal_entry_post', enabled: true, mandatory: false, thresholdAmount: null, approverRoles: ['admin'], requiredApprovals: 1, expiryHours: 72 };
  const makeRes = () => {
    const res: any = {};
    res.status = jest.fn(() => res);
    res.json = jest.fn(() => res);
    return res;
  };
  const preview = { fundId: 1, fundName: 'PE', periodEndDate: '2026-11-30', functionalCurrency: 'USD', maxRateAgeDays: 5, netGainLoss: '-1250.00', canPost: true };
  afterEach(() => jest.restoreAllMocks());

  it('aliases FX revaluation post and reverse to journal_entry_post', () => {
    expect(policyKeyFor('fx_revaluation_post')).toBe('journal_entry_post');
    expect(policyKeyFor('fx_revaluation_reverse')).toBe('journal_entry_post');
  });

  it('holds a revaluation for a second user when the policy is on, and posts directly when it is off', async () => {
    jest.spyOn(fxService, 'preview').mockResolvedValue(preview);
    const post = jest.spyOn(fxService, 'post').mockResolvedValue({ id: 9 });
    const create = jest.spyOn(approvalService, 'createPendingRequest').mockResolvedValue({ id: 31, status: 'pending' });
    const req: any = { user: { id: 5, role: 'manager' }, body: { fundId: 1, periodEndDate: '2026-11-30' }, params: {} };

    jest.spyOn(approvalService, 'resolvePolicy').mockResolvedValue(enabled);
    let res = makeRes();
    await fxController.postRevaluation(req, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(202);
    expect(res.json.mock.calls[0][0].data).toMatchObject({ approvalRequired: true, approvalRequestId: 31 });
    expect((create.mock.calls[0] as any[])[0]).toMatchObject({ actionType: 'fx_revaluation_post', amount: '1250.00', payload: { fundId: 1, periodEndDate: '2026-11-30', netGainLoss: '-1250.00', autoReverse: false } });
    expect(post).not.toHaveBeenCalled();

    jest.spyOn(approvalService, 'resolvePolicy').mockResolvedValue({ ...enabled, enabled: false });
    res = makeRes();
    await fxController.postRevaluation(req, res, jest.fn());
    expect(res.status).toHaveBeenCalledWith(201);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('executors post / reverse in the approval savepoint and refuse if the figure moved', async () => {
    const executors: Record<string, any> = {};
    registerFxExecutors({ registerExecutor: (type: string, fn: any) => { executors[type] = fn; } });
    const ctx = { transaction: { id: 'sp' }, actor: { id: 8, role: 'admin' }, makerId: 5, approverIds: [8], approvalRequestId: 31 };
    jest.spyOn(fxService, 'preview').mockResolvedValue(preview);
    const post = jest.spyOn(fxService, 'post').mockResolvedValue({ id: 9, journalEntryId: 70 });
    const payload = { fundId: 1, periodEndDate: '2026-11-30', maxRateAgeDays: 5, autoReverse: false, netGainLoss: '-1250.00' };
    await expect(executors.fx_revaluation_post({ payload }, ctx)).resolves.toMatchObject({ runId: 9, journalEntryId: 70 });
    expect(post).toHaveBeenCalledWith(1, '2026-11-30', { maxRateAgeDays: 5, autoReverse: false, userId: 8 }, ctx.transaction);
    await expect(executors.fx_revaluation_post({ payload: { ...payload, netGainLoss: '-1.00' } }, ctx)).rejects.toThrow(/changed since approval/);

    jest.spyOn(FXRevaluationRun, 'findByPk').mockResolvedValue({ id: 9, netGainLoss: '-1250.00' } as any);
    const reverse = jest.spyOn(fxService, 'reverse').mockResolvedValue({ id: 9, reversalJournalEntryId: 71 });
    await expect(executors.fx_revaluation_reverse({ payload: { runId: 9, netGainLoss: '-1250.00', reason: 'wrong rate', reversalDate: null } }, ctx))
      .resolves.toMatchObject({ reversalJournalEntryId: 71 });
    expect(reverse).toHaveBeenCalledWith(9, { reversalDate: undefined, reason: 'wrong rate', userId: 8 }, ctx.transaction);
  });

  it('creates an auto-posting automated entry as a draft and holds its posting when the policy is on', async () => {
    const controller = new GeneralLedgerController();
    jest.spyOn(sequelize, 'transaction').mockImplementation((async (fn: any) => (typeof fn === 'function' ? fn({}) : { commit: jest.fn(), rollback: jest.fn() })) as any);
    const auto = jest.spyOn(GeneralLedgerService.prototype, 'createAutomatedJournalEntry').mockResolvedValue({ id: 40 });
    const postJe = jest.spyOn(GeneralLedgerService.prototype, 'postJournalEntry').mockResolvedValue({ id: 40, status: 'posted' });
    jest.spyOn(JournalEntry, 'findByPk').mockResolvedValue({
      id: 40, entryNumber: 'JE-40', totalDebitAmount: '500.00', fundId: 1, description: 'fee', canPost: () => true,
    });
    const create = jest.spyOn(approvalService, 'createPendingRequest').mockResolvedValue({ id: 32, status: 'pending' });
    const req: any = { user: { id: 5, role: 'manager' }, body: { sourceSystem: 'stratcap', sourceType: 'fee', entryDate: '2026-12-01', description: 'fee', fundId: 1, sourceData: {} } };

    jest.spyOn(approvalService, 'resolvePolicy').mockResolvedValue(enabled);
    let res = makeRes();
    await controller.createAutomatedJournalEntry(req, res);
    expect((auto.mock.calls[0] as any[])[2]).toEqual({ autoPost: false });
    expect(res.status).toHaveBeenCalledWith(202);
    expect((create.mock.calls[0] as any[])[0]).toMatchObject({ actionType: 'journal_entry_post', entityId: 40, amount: '500.00' });
    expect(postJe).not.toHaveBeenCalled();

    jest.spyOn(approvalService, 'resolvePolicy').mockResolvedValue({ ...enabled, enabled: false });
    res = makeRes();
    await controller.createAutomatedJournalEntry(req, res);
    expect((auto.mock.calls[1] as any[])[2]).toBeUndefined();
    expect(res.status).toHaveBeenCalledWith(201);
  });
});
