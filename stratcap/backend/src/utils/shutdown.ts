import logger from './logger';

type ShutdownHook = () => Promise<void> | void;

const hooks: { name: string; fn: ShutdownHook }[] = [];

/**
 * Registers work to run on SIGTERM/SIGINT after the HTTP server stops accepting connections.
 * Hooks run in reverse registration order, so a worker registered after the Redis/DB hooks is
 * stopped before the connections it uses are closed.
 */
export function registerShutdownHook(fn: ShutdownHook, name = fn.name || 'anonymous'): void {
  hooks.push({ name, fn });
}

/** Runs every hook (LIFO); a failing hook is logged and does not stop the others. */
export async function runShutdownHooks(): Promise<void> {
  for (const { name, fn } of [...hooks].reverse()) {
    try {
      await fn();
    } catch (error: any) {
      logger.error(`Shutdown hook "${name}" failed: ${error?.message}`);
    }
  }
}
