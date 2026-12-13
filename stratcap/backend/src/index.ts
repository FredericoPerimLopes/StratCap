import { Server } from 'http';
import app from './app';
import { config, initializeSecrets } from './config/config';
import sequelize, { connectDatabase } from './db/database';
import logger from './utils/logger';
import { closeRedis, getRedis } from './utils/redis';
import { registerShutdownHook, runShutdownHooks } from './utils/shutdown';
import { flushAlerts, sendAlert } from './utils/alerting';
import { startFxFeedScheduler } from './services/fx/FxFeedScheduler';
import { startNotificationWorker } from './services/notifications/worker';
import { ensureBootstrapAdmin } from './services/bootstrapAdmin';

// Hooks run in reverse order: anything registered later (background workers) stops before
// Redis and the database pool are closed.
registerShutdownHook(() => sequelize.close(), 'database');
registerShutdownHook(closeRedis, 'redis');

const SHUTDOWN_TIMEOUT_MS = parseInt(process.env.SHUTDOWN_TIMEOUT_MS || '15000', 10);

let server: Server | undefined;
let shuttingDown = false;

const shutdown = async (reason: string, exitCode: number): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${reason}: shutting down gracefully`);

  const forceExit = setTimeout(() => {
    logger.error(`Graceful shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms, forcing exit`);
    process.exit(exitCode || 1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  if (server) {
    const closing = server;
    // Stop accepting connections and wait for in-flight requests to finish.
    await new Promise<void>((resolve) => {
      closing.close(() => resolve());
      closing.closeIdleConnections();
    });
  }
  await runShutdownHooks();
  await flushAlerts();
  logger.info('Shutdown complete');
  process.exit(exitCode);
};

process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
process.on('SIGINT', () => void shutdown('SIGINT', 0));

process.on('unhandledRejection', (reason: unknown) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  logger.error({ message: `UNHANDLED REJECTION: ${err.message}`, name: err.name, stack: err.stack });
  sendAlert({ kind: 'unhandled_rejection', errorName: err.name, message: err.message });
  void shutdown('Unhandled rejection', 1);
});

process.on('uncaughtException', (err: Error) => {
  logger.error({ message: `UNCAUGHT EXCEPTION: ${err.message}`, name: err.name, stack: err.stack });
  sendAlert({ kind: 'uncaught_exception', errorName: err.name, message: err.message });
  void shutdown('Uncaught exception', 1);
});

const startServer = async () => {
  try {
    // Initialize secure secrets management
    logger.info('Initializing secrets management...');
    await initializeSecrets();
    logger.info('Secrets management initialized successfully');

    // Connect to database
    await connectDatabase();
    await ensureBootstrapAdmin();
    getRedis();

    // Start background workers here and pair each with registerShutdownHook(stopFn).
    startFxFeedScheduler(); // no-op unless FX_FEED_ENABLED=true; registers its own shutdown hook
    startNotificationWorker(); // NOTIFICATION_WORKER_ENABLED (default on outside tests); registers its own shutdown hook

    server = app.listen(config.port, () => {
      logger.info(`Server running on port ${config.port} in ${config.env} mode`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();
