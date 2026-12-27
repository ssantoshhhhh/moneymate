import 'dotenv/config';
import { EnvironmentValidationError, getEnvironment, type Environment } from '../../config/environment.js';

/** Loads configuration or exits with a readable error (no secret values). */
export function loadEnvironmentOrExit(): Environment {
  try {
    return getEnvironment();
  } catch (err) {
    if (err instanceof EnvironmentValidationError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}

/**
 * Registers SIGTERM/SIGINT/fatal-error handlers that run `shutdown` once and
 * force-exit after `timeoutMs`.
 */
export function onShutdown(
  logger: {
    info: (o: object, m: string) => void;
    error: (o: object, m: string) => void;
    fatal: (o: object, m: string) => void;
    flush: () => void;
  },
  timeoutMs: number,
  shutdown: () => Promise<void>,
): void {
  let started = false;
  const run = async (signal: string, exitCode: number) => {
    if (started) return;
    started = true;
    logger.info({ signal }, 'shutdown started');
    const force = setTimeout(() => {
      logger.error({ timeoutMs }, 'graceful shutdown timed out - forcing exit');
      process.exit(1);
    }, timeoutMs);
    force.unref();
    try {
      await shutdown();
      logger.info({}, 'shutdown complete');
    } catch (err) {
      logger.error({ err }, 'error during shutdown');
      exitCode = 1;
    } finally {
      clearTimeout(force);
      logger.flush();
      process.exit(exitCode);
    }
  };
  process.on('SIGTERM', () => void run('SIGTERM', 0));
  process.on('SIGINT', () => void run('SIGINT', 0));
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'unhandled promise rejection');
    void run('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught exception');
    void run('uncaughtException', 1);
  });
}
