export interface HealthCheckResult {
  ok: boolean;
  detail?: string;
}

export interface HealthCheckReport extends HealthCheckResult {
  name: string;
  critical: boolean;
  durationMs: number;
}

export interface HealthReport {
  ok: boolean;
  checks: HealthCheckReport[];
}

interface RegisteredCheck {
  check: () => Promise<HealthCheckResult>;
  critical: boolean;
}

const checks = new Map<string, RegisteredCheck>();

const timeoutMs = (): number => parseInt(process.env.READINESS_CHECK_TIMEOUT_MS || '2000', 10);

/**
 * Registers a readiness check. Critical checks (the default) make GET /ready answer 503 when they
 * fail; non-critical ones are reported but never fail readiness. Re-registering a name replaces it.
 */
export function registerHealthCheck(
  name: string,
  check: () => Promise<{ ok: boolean; detail?: string }>,
  opts?: { critical?: boolean }
): void {
  checks.set(name, { check, critical: opts?.critical ?? true });
}

export function unregisterHealthCheck(name: string): void {
  checks.delete(name);
}

const runOne = async (name: string, entry: RegisteredCheck, limitMs: number): Promise<HealthCheckReport> => {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<HealthCheckResult>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, detail: `timed out after ${limitMs}ms` }), limitMs);
    });
    const result = await Promise.race([entry.check(), timeout]);
    return { name, critical: entry.critical, ok: !!result.ok, detail: result.detail, durationMs: Date.now() - started };
  } catch (error) {
    return {
      name,
      critical: entry.critical,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Runs every registered check in parallel, each bounded by READINESS_CHECK_TIMEOUT_MS. */
export async function runHealthChecks(): Promise<HealthReport> {
  const limitMs = timeoutMs();
  const results = await Promise.all(
    Array.from(checks.entries()).map(([name, entry]) => runOne(name, entry, limitMs))
  );
  return { ok: results.every((r) => r.ok || !r.critical), checks: results };
}
