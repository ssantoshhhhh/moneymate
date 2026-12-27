import 'dotenv/config';
import { createDatabaseClient } from '../src/config/database.js';
import { getEnvironment } from '../src/config/environment.js';
import { SYSTEM_EXPENSE_CATEGORIES, SYSTEM_INCOME_CATEGORIES } from '../src/shared/constants/categories.js';

/**
 * Idempotent seed: inserts system categories that do not exist yet.
 * Safe to run on every deploy.
 */
async function seed(): Promise<void> {
  const env = getEnvironment();
  const db = createDatabaseClient({ url: env.DATABASE_URL, poolMax: 2 });

  const rows = [
    ...SYSTEM_EXPENSE_CATEGORIES.map((name) => ({ name, kind: 'EXPENSE' as const })),
    ...SYSTEM_INCOME_CATEGORIES.map((name) => ({ name, kind: 'INCOME' as const })),
  ];

  try {
    let created = 0;
    for (const row of rows) {
      const existing = await db.category.findFirst({
        where: { userId: null, kind: row.kind, name: row.name },
      });
      if (!existing) {
        await db.category.create({ data: { ...row, isSystem: true } });
        created += 1;
      }
    }
    process.stdout.write(
      `Seed complete: ${created} system categories created, ${rows.length - created} already present.\n`,
    );
  } finally {
    await db.$disconnect();
  }
}

seed().catch((err: unknown) => {
  process.stderr.write(`Seed failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
