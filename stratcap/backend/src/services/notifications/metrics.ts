import { Counter, Gauge } from 'prom-client';
import { metricsRegistry } from '../../utils/metrics';

export const notificationsSentTotal = new Counter({
  name: 'stratcap_notifications_sent_total',
  help: 'Outbox notifications delivered to the mail transport',
  registers: [metricsRegistry],
});

export const notificationsFailedTotal = new Counter({
  name: 'stratcap_notifications_failed_total',
  help: 'Outbox delivery attempts that failed (each will be retried or dead-lettered)',
  registers: [metricsRegistry],
});

export const notificationsDeadLetterTotal = new Counter({
  name: 'stratcap_notifications_dead_letter_total',
  help: 'Outbox notifications moved to dead_letter after their final attempt',
  registers: [metricsRegistry],
});

export const notificationsPending = new Gauge({
  name: 'stratcap_notifications_pending',
  help: 'Outbox notifications awaiting delivery (pending, in flight, or waiting for a retry)',
  registers: [metricsRegistry],
});
