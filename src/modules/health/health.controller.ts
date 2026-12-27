import { Router } from 'express';
import type { HealthService } from './health.service.js';

export function createHealthRouter(health: HealthService): Router {
  const router = Router();

  /** Liveness - is the process alive? Never touches dependencies. */
  router.get('/health/live', (_req, res) => {
    res.status(200).json(health.liveness());
  });

  /** Readiness - can we serve traffic? 503 if a critical dependency is down. */
  router.get('/health/ready', async (_req, res) => {
    const report = await health.readiness();
    res.status(report.status === 'unavailable' ? 503 : 200).json(report);
  });

  /** Convenience alias used by simple uptime monitors. */
  router.get('/health', async (_req, res) => {
    const report = await health.readiness();
    res.status(report.status === 'unavailable' ? 503 : 200).json({ status: report.status });
  });

  return router;
}
