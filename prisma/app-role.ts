/**
 * Creates / updates the least-privilege role the API and worker use at runtime.
 * Runs as the database owner (the `migrate` service) after migrations:
 *
 *   APP_DATABASE_USER=moneymate_app APP_DATABASE_PASSWORD=... npm run db:app-role
 *
 * The role can read/write data but cannot change the schema, cannot modify or
 * delete audit-log rows directly (only the user-deletion cascade removes them),
 * and cannot see the migration history. Idempotent; skipped when no separate
 * app role is configured (local development uses the owner).
 */
import 'dotenv/config';
import { createDatabaseClient } from '../src/config/database.js';

export async function applyAppRole(ownerUrl: string, user: string, password: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(user))
    throw new Error('APP_DATABASE_USER must be a lowercase identifier');
  if (password.length < 16) throw new Error('APP_DATABASE_PASSWORD must be at least 16 characters');
  const db = createDatabaseClient({ url: ownerUrl, poolMax: 1 });
  try {
    await db.$transaction(async (tx) => {
      // Values travel as settings, never interpolated into SQL text.
      await tx.$executeRaw`SELECT set_config('mm.app_user', ${user}, true), set_config('mm.app_password', ${password}, true)`;
      await tx.$executeRawUnsafe(`
        DO $$
        DECLARE
          u text := current_setting('mm.app_user');
          p text := current_setting('mm.app_password');
        BEGIN
          IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = u) THEN
            EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', u, p);
          ELSE
            EXECUTE format('ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE', u, p);
          END IF;
          EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), u);
          EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', u);
          EXECUTE format('REVOKE CREATE ON SCHEMA public FROM %I', u);
          EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', u);
          EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', u);
          EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM %I', u);
          EXECUTE format('REVOKE ALL ON _prisma_migrations FROM %I', u);
          EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', u);
          -- Tables created by future migrations get data access automatically.
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', u);
          EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', u);
        END
        $$;`);
    });
  } finally {
    await db.$disconnect();
  }
}

const isMain = process.argv[1]?.endsWith('app-role.ts') || process.argv[1]?.endsWith('app-role.js');
if (isMain) {
  const user = process.env.APP_DATABASE_USER;
  const password = process.env.APP_DATABASE_PASSWORD;
  const owner = process.env.DATABASE_URL;
  if (!user || !password || !owner || new URL(owner).username === user) {
    process.stdout.write(
      'App role: not configured (APP_DATABASE_USER/APP_DATABASE_PASSWORD) - skipping; the app uses the owner role.\n',
    );
  } else {
    applyAppRole(owner, user, password)
      .then(() => process.stdout.write(`App role "${user}" configured (data access only).\n`))
      .catch((e: unknown) => {
        process.stderr.write(`App role failed: ${e instanceof Error ? e.message : String(e)}\n`);
        process.exit(1);
      });
  }
}
