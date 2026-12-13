import { Op, QueryTypes, Transaction } from 'sequelize';
import { Decimal } from 'decimal.js';
import sequelize from '../../db/database';
import FXRate from '../../models/FXRate';
import FXFeedRun, { FXFeedRunTrigger } from '../../models/FXFeedRun';
import { AppError } from '../../middleware/errorHandler';
import logger from '../../utils/logger';
import { FxFeedConfig, getFxFeedConfig } from './fxFeedConfig';
import { buildProviders, deriveCrossRates, DerivedRate, FX_FEED_PROVIDER_IDS } from './providers';
import { FxRateProvider } from './providers/types';

/** Feed rates are stored as `spot` rows. Period-end processes prefer a `closing` row for the same date when one exists. */
export const FEED_RATE_TYPE = 'spot' as const;
const LOCK_KEY = 'stratcap:fx-feed-ingest';

export type FeedUpsertDecision = 'insert' | 'update' | 'unchanged' | 'protected';

/**
 * Manual-vs-feed precedence for one (pair, rate type, date) slot:
 * - nothing stored yet            -> insert the feed rate
 * - stored row from another source (manual entry, demo seed, a different provider) -> protected, never overwritten
 * - stored row from this provider -> update only when the rate changed, otherwise unchanged
 * A manual entry made later through POST /api/fx/rates always replaces a feed row (source becomes 'manual').
 */
export function decideFeedUpsert(
  existing: { rate: string; source: string } | null | undefined,
  providerId: string,
  newRate: string
): FeedUpsertDecision {
  if (!existing) return 'insert';
  if (existing.source !== providerId) return 'protected';
  return new Decimal(existing.rate).equals(new Decimal(newRate)) ? 'unchanged' : 'update';
}

export interface FeedIngestCounts {
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  protectedCount: number;
  protectedPairs: string[];
}

export interface SyncResult {
  status: 'success' | 'failed' | 'skipped';
  reason?: string;
  run?: FXFeedRun;
}

export interface SyncOptions {
  provider?: string;
  trigger?: FXFeedRunTrigger;
  userId?: number | null;
  now?: Date;
}

export class FxFeedService {
  constructor(private readonly configSource: () => FxFeedConfig = getFxFeedConfig) {}

  resolveProvider(providerId?: string): { provider: FxRateProvider; config: FxFeedConfig } {
    const config = this.configSource();
    const id = String(providerId || config.provider).trim().toLowerCase();
    if (!(FX_FEED_PROVIDER_IDS as readonly string[]).includes(id)) {
      throw new AppError(`Unknown FX feed provider "${id}". Allowed: ${FX_FEED_PROVIDER_IDS.join(', ')}`, 400);
    }
    const provider = buildProviders(config)[id];
    if (!provider.isConfigured()) {
      throw new AppError(`FX feed provider "${id}" is not configured (set OPENEXCHANGERATES_APP_ID)`, 400);
    }
    return { provider, config };
  }

  async ingestRates(
    derived: DerivedRate[],
    providerId: string,
    rateDate: string,
    runId: number,
    transaction: Transaction
  ): Promise<FeedIngestCounts> {
    const counts: FeedIngestCounts = { insertedCount: 0, updatedCount: 0, unchangedCount: 0, protectedCount: 0, protectedPairs: [] };
    const existingRows = await FXRate.findAll({
      where: {
        rateType: FEED_RATE_TYPE,
        effectiveDate: rateDate,
        baseCurrency: { [Op.in]: Array.from(new Set(derived.map(d => d.baseCurrency))) },
        quoteCurrency: { [Op.in]: Array.from(new Set(derived.map(d => d.quoteCurrency))) },
      },
      transaction,
    });
    const byPair = new Map(existingRows.map(r => [`${r.baseCurrency}/${r.quoteCurrency}`, r]));

    for (const d of derived) {
      const pair = `${d.baseCurrency}/${d.quoteCurrency}`;
      const existing = byPair.get(pair);
      const decision = decideFeedUpsert(existing, providerId, d.rate);
      if (decision === 'insert') {
        await FXRate.create({
          baseCurrency: d.baseCurrency,
          quoteCurrency: d.quoteCurrency,
          rate: d.rate,
          rateType: FEED_RATE_TYPE,
          effectiveDate: rateDate,
          source: providerId,
          createdBy: null,
          feedRunId: runId,
        }, { transaction });
        counts.insertedCount += 1;
      } else if (decision === 'update') {
        await existing!.update({ rate: d.rate, feedRunId: runId }, { transaction });
        counts.updatedCount += 1;
      } else if (decision === 'unchanged') {
        counts.unchangedCount += 1;
      } else {
        counts.protectedCount += 1;
        counts.protectedPairs.push(`${pair} (${existing!.source})`);
      }
    }
    return counts;
  }

  /**
   * Fetch, validate and store one provider snapshot. Only one process across all replicas ingests at a
   * time (transaction-scoped Postgres advisory lock); a concurrent caller gets `skipped`. The whole batch
   * is written in that one transaction, so a validation or DB failure stores nothing. Never throws for
   * feed/network problems: they become a `failed` run row.
   */
  async syncNow(options: SyncOptions = {}): Promise<SyncResult> {
    const { provider, config } = this.resolveProvider(options.provider);
    const trigger: FXFeedRunTrigger = options.trigger || 'manual';
    const now = options.now || new Date();

    const t = await sequelize.transaction();
    let finished = false;
    const finish = async (commit: boolean) => {
      if (finished) return;
      finished = true;
      if (commit) await t.commit();
      else await t.rollback();
    };

    let run: FXFeedRun | null = null;
    try {
      const [lock] = await sequelize.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_xact_lock(hashtext(:key)) AS locked',
        { replacements: { key: LOCK_KEY }, type: QueryTypes.SELECT, transaction: t }
      );
      if (!lock?.locked) {
        await finish(false);
        return { status: 'skipped', reason: 'Another FX feed sync is already running' };
      }

      if (trigger === 'scheduler') {
        const spacingMs = (config.intervalMinutes * 60000) / 2;
        const recent = await FXFeedRun.findOne({
          where: { provider: provider.id, status: 'success', startedAt: { [Op.gte]: new Date(now.getTime() - spacingMs) } },
          order: [['startedAt', 'DESC']],
          transaction: t,
        });
        if (recent) {
          await finish(false);
          return { status: 'skipped', reason: `Run ${recent.id} already ingested ${provider.id} this interval`, run: recent };
        }
      }

      // Outside the ingest transaction on purpose: the run row must survive a rollback.
      run = await FXFeedRun.create({
        provider: provider.id,
        trigger,
        status: 'running',
        startedAt: now,
        triggeredBy: options.userId ?? null,
        details: { baseCurrencies: config.baseCurrencies, currencies: config.currencies },
      });

      const snapshot = await provider.fetchSnapshot({ timeoutMs: config.timeoutMs, now, maxRateAgeDays: config.maxRateAgeDays });
      const derived = deriveCrossRates(snapshot, config.baseCurrencies, config.currencies);
      const counts = await this.ingestRates(derived, provider.id, snapshot.rateDate, run.id, t);
      await finish(true);

      await run.update({
        status: 'success',
        rateDate: snapshot.rateDate,
        fetchedCount: Object.keys(snapshot.rates).length,
        derivedCount: derived.length,
        insertedCount: counts.insertedCount,
        updatedCount: counts.updatedCount,
        unchangedCount: counts.unchangedCount,
        protectedCount: counts.protectedCount,
        finishedAt: new Date(),
        details: { ...(run.details || {}), anchorCurrency: snapshot.anchorCurrency, protectedPairs: counts.protectedPairs },
      });
      logger.info('FX feed sync succeeded', {
        runId: run.id, provider: provider.id, rateDate: snapshot.rateDate, ...counts, protectedPairs: undefined,
      });
      return { status: 'success', run };
    } catch (error: any) {
      try {
        await finish(false);
      } catch (rollbackError) {
        logger.error('FX feed rollback failed', { error: String(rollbackError) });
      }
      const message = String(error?.message || error).slice(0, 1000);
      logger.error('FX feed sync failed', { provider: provider.id, runId: run?.id, error: message });
      if (!run) {
        // Could not even record the run (DB down): surface as failed without a row.
        return { status: 'failed', reason: message };
      }
      try {
        await run.update({ status: 'failed', error: message, finishedAt: new Date() });
      } catch (updateError) {
        logger.error('Could not record failed FX feed run', { runId: run.id, error: String(updateError) });
      }
      return { status: 'failed', reason: message, run };
    }
  }

  async listRuns(filters: { provider?: string; status?: string; limit?: number; offset?: number } = {}) {
    const where: Record<string, any> = {};
    if (filters.provider) {
      if (!(FX_FEED_PROVIDER_IDS as readonly string[]).includes(filters.provider)) {
        throw new AppError(`Invalid provider "${filters.provider}"`, 400);
      }
      where.provider = filters.provider;
    }
    if (filters.status) {
      if (!['running', 'success', 'failed'].includes(filters.status)) {
        throw new AppError(`Invalid status "${filters.status}"`, 400);
      }
      where.status = filters.status;
    }
    const limit = Math.min(Math.max(Number(filters.limit) || 25, 1), 100);
    const offset = Math.max(Number(filters.offset) || 0, 0);
    const { rows, count } = await FXFeedRun.findAndCountAll({
      where,
      order: [['startedAt', 'DESC'], ['id', 'DESC']],
      limit,
      offset,
    });
    return { runs: rows, total: count, limit, offset };
  }

  async getFeedSummary() {
    const config = this.configSource();
    const providers = buildProviders(config);
    const [lastRun, lastSuccess] = await Promise.all([
      FXFeedRun.findOne({ where: { provider: config.provider }, order: [['startedAt', 'DESC'], ['id', 'DESC']] }),
      FXFeedRun.findOne({ where: { provider: config.provider, status: 'success' }, order: [['startedAt', 'DESC'], ['id', 'DESC']] }),
    ]);
    return {
      enabled: config.enabled,
      provider: config.provider,
      providerConfigured: Boolean(providers[config.provider]?.isConfigured()),
      availableProviders: Object.values(providers).map(p => ({
        id: p.id, label: p.label, anchorCurrency: p.anchorCurrency, configured: p.isConfigured(),
      })),
      intervalMinutes: config.intervalMinutes,
      currencies: config.currencies,
      baseCurrencies: config.baseCurrencies,
      timeoutMs: config.timeoutMs,
      maxRateAgeDays: config.maxRateAgeDays,
      rateType: FEED_RATE_TYPE,
      lastRun,
      lastSuccessfulRun: lastSuccess,
      lastRateDate: lastSuccess?.rateDate ?? null,
    };
  }
}

export default new FxFeedService();
