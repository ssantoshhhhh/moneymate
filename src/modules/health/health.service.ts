/**
 * Health checks.
 *
 * - Liveness: the process is up and the event loop responds. No dependencies.
 * - Readiness: every registered dependency (database, redis, reporting
 *   service...) answered within its timeout. Used by Docker / load balancers.
 *
 * Checks are registered by the composition root, so this module has no direct
 * dependency on Prisma, Redis or any other client.
 */

export type DependencyStatus = 'up' | 'down';

export interface DependencyCheck {
  name: string;
  /** Resolve when healthy, reject when not. */
  check: () => Promise<void>;
  /** Non-critical dependencies are reported but do not fail readiness. */
  critical?: boolean;
  timeoutMs?: number;
}

export interface DependencyResult {
  name: string;
  status: DependencyStatus;
  critical: boolean;
  latencyMs: number;
  error?: string;
}

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'unavailable';
  checkedAt: string;
  dependencies: DependencyResult[];
}

export interface LivenessReport {
  status: 'ok';
  uptimeSeconds: number;
  version: string;
}

const DEFAULT_TIMEOUT_MS = 2000;

export class HealthService {
  private readonly startedAt: number;
  private shuttingDown = false;

  constructor(
    private readonly checks: DependencyCheck[],
    private readonly version: string,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
  }

  /** Called on SIGTERM so the load balancer drains traffic before we exit. */
  markShuttingDown(): void {
    this.shuttingDown = true;
  }

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  liveness(): LivenessReport {
    return {
      status: 'ok',
      uptimeSeconds: Math.floor((this.now() - this.startedAt) / 1000),
      version: this.version,
    };
  }

  async readiness(): Promise<ReadinessReport> {
    const dependencies = await Promise.all(this.checks.map((c) => this.runCheck(c)));
    const criticalDown = dependencies.some((d) => d.critical && d.status === 'down');
    const anyDown = dependencies.some((d) => d.status === 'down');

    let status: ReadinessReport['status'] = 'ok';
    if (this.shuttingDown || criticalDown) status = 'unavailable';
    else if (anyDown) status = 'degraded';

    return { status, checkedAt: new Date(this.now()).toISOString(), dependencies };
  }

  private async runCheck(dep: DependencyCheck): Promise<DependencyResult> {
    const critical = dep.critical ?? true;
    const timeoutMs = dep.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const start = performance.now();
    let timer: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        dep.check(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      return { name: dep.name, status: 'up', critical, latencyMs: elapsed(start) };
    } catch (err) {
      // Only a short, non-sensitive reason is surfaced (no connection strings).
      const reason =
        err instanceof Error && err.message.startsWith('timed out') ? err.message : 'check failed';
      return { name: dep.name, status: 'down', critical, latencyMs: elapsed(start), error: reason };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function elapsed(start: number): number {
  return Math.round(performance.now() - start);
}
