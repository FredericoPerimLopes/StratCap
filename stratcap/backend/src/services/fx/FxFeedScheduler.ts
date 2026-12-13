import logger from '../../utils/logger';
import { registerShutdownHook } from '../../utils/shutdown';
import { getFxFeedConfig } from './fxFeedConfig';
import fxFeedService, { FxFeedService, SyncResult } from './FxFeedService';

const FIRST_TICK_DELAY_MS = 15000;

export interface FxFeedSchedulerState {
  enabled: boolean;
  running: boolean;
  tickInProgress: boolean;
  intervalMinutes: number;
  provider: string;
  lastTickAt: string | null;
  lastTickStatus: SyncResult['status'] | null;
  nextRunAt: string | null;
}

/**
 * In-process timer that calls FxFeedService.syncNow on an interval. Off unless FX_FEED_ENABLED=true.
 * Every replica may run it: the service's advisory lock and per-interval spacing make sure only one
 * replica ingests per tick. Ticks never overlap inside one process and never throw.
 */
export class FxFeedScheduler {
  private timer: NodeJS.Timeout | null = null;
  private tickInProgress = false;
  private lastTickAt: Date | null = null;
  private lastTickStatus: SyncResult['status'] | null = null;
  private nextRunAt: Date | null = null;
  private hookRegistered = false;
  private currentTick: Promise<SyncResult | null> | null = null;

  constructor(private readonly service: FxFeedService = fxFeedService) {}

  start(): boolean {
    const config = getFxFeedConfig();
    if (!config.enabled) {
      logger.info('FX feed scheduler disabled (FX_FEED_ENABLED is not "true")');
      return false;
    }
    if (this.timer) return true;
    try {
      this.service.resolveProvider(config.provider);
    } catch (error: any) {
      logger.warn(`FX feed scheduler not started: ${error?.message}`);
      return false;
    }
    if (!this.hookRegistered) {
      registerShutdownHook(() => this.stop(), 'fx-feed-scheduler');
      this.hookRegistered = true;
    }
    this.schedule(FIRST_TICK_DELAY_MS);
    logger.info(`FX feed scheduler started: provider=${config.provider} every ${config.intervalMinutes} min`);
    return true;
  }

  /** Clears the timer and waits for an in-flight tick (bounded by the feed timeout) before DB shutdown. */
  async stop(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.nextRunAt = null;
    if (this.currentTick) await this.currentTick;
  }

  isRunning(): boolean {
    return this.timer !== null;
  }

  private schedule(delayMs: number) {
    this.nextRunAt = new Date(Date.now() + delayMs);
    this.timer = setTimeout(() => {
      void this.tick().finally(() => {
        if (this.timer) this.schedule(getFxFeedConfig().intervalMinutes * 60000);
      });
    }, delayMs);
    this.timer.unref?.();
  }

  tick(): Promise<SyncResult | null> {
    if (this.tickInProgress) return Promise.resolve(null);
    this.currentTick = this.runTick().finally(() => {
      this.currentTick = null;
    });
    return this.currentTick;
  }

  private async runTick(): Promise<SyncResult | null> {
    this.tickInProgress = true;
    this.lastTickAt = new Date();
    try {
      const result = await this.service.syncNow({ trigger: 'scheduler' });
      this.lastTickStatus = result.status;
      if (result.status === 'skipped') logger.debug?.(`FX feed tick skipped: ${result.reason}`);
      return result;
    } catch (error: any) {
      this.lastTickStatus = 'failed';
      logger.error('FX feed scheduler tick failed', { error: error?.message || String(error) });
      return null;
    } finally {
      this.tickInProgress = false;
    }
  }

  getState(): FxFeedSchedulerState {
    const config = getFxFeedConfig();
    return {
      enabled: config.enabled,
      running: this.isRunning(),
      tickInProgress: this.tickInProgress,
      intervalMinutes: config.intervalMinutes,
      provider: config.provider,
      lastTickAt: this.lastTickAt?.toISOString() ?? null,
      lastTickStatus: this.lastTickStatus,
      nextRunAt: this.nextRunAt?.toISOString() ?? null,
    };
  }
}

export const fxFeedScheduler = new FxFeedScheduler();

/** One-line hook for src/index.ts. Safe to call when disabled. */
export function startFxFeedScheduler(): boolean {
  return fxFeedScheduler.start();
}

export default fxFeedScheduler;
