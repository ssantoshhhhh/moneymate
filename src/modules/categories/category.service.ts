import type { DatabaseClient } from '../../config/database.js';
import { ConflictError, ValidationError } from '../../shared/errors/app-error.js';
import { CATEGORY_SYNONYMS } from './category-keywords.js';

export type CategoryKindName = 'INCOME' | 'EXPENSE';

export interface CategoryRef {
  id: string;
  name: string;
  kind: CategoryKindName;
  isSystem: boolean;
}

/**
 * System categories (shared, user_id NULL) + the user's custom categories.
 * Lookups are case-insensitive and understand common synonyms.
 */
export class CategoryService {
  private systemCache: CategoryRef[] | null = null;

  constructor(private readonly db: DatabaseClient) {}

  async list(userId: string): Promise<CategoryRef[]> {
    const [system, custom] = await Promise.all([
      this.system(),
      this.db.category.findMany({ where: { userId, isArchived: false }, orderBy: { name: 'asc' } }),
    ]);
    return [...system, ...custom.map((c) => ({ id: c.id, name: c.name, kind: c.kind, isSystem: false }))];
  }

  async names(userId: string): Promise<{ expense: string[]; income: string[] }> {
    const all = await this.list(userId);
    return {
      expense: all.filter((c) => c.kind === 'EXPENSE').map((c) => c.name),
      income: all.filter((c) => c.kind === 'INCOME').map((c) => c.name),
    };
  }

  async resolve(
    userId: string,
    name: string | null | undefined,
    kind: CategoryKindName,
  ): Promise<CategoryRef | null> {
    if (!name) return null;
    const all = (await this.list(userId)).filter((c) => c.kind === kind);
    const n = name.trim().toLowerCase();
    const exact = all.find((c) => c.name.toLowerCase() === n);
    if (exact) return exact;
    const synonym = CATEGORY_SYNONYMS[n];
    if (synonym) {
      const s = all.find((c) => c.name === synonym);
      if (s) return s;
    }
    // Plural / singular tolerance: "grocery" ~ "Groceries", "bill" ~ "Bills"
    const loose = all.find((c) => {
      const cn = c.name.toLowerCase();
      return cn.replace(/(ies|s)$/, '') === n.replace(/(ies|y|s)$/, '');
    });
    return loose ?? null;
  }

  async other(kind: CategoryKindName): Promise<CategoryRef> {
    const found = (await this.system()).find((c) => c.kind === kind && c.name === 'Other');
    if (!found) throw new Error('system category "Other" missing - run the seed');
    return found;
  }

  async create(userId: string, name: string, kind: CategoryKindName): Promise<CategoryRef> {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!/^[\p{L}\p{N} &'-]{2,40}$/u.test(clean)) {
      throw new ValidationError('Category names must be 2-40 letters, numbers or spaces.');
    }
    const existing = await this.resolve(userId, clean, kind);
    if (existing && existing.name.toLowerCase() === clean.toLowerCase()) {
      throw new ConflictError(`You already have a "${existing.name}" category.`);
    }
    const display = clean.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    const c = await this.db.category.create({ data: { userId, name: display, kind } });
    return { id: c.id, name: c.name, kind: c.kind, isSystem: false };
  }

  private async system(): Promise<CategoryRef[]> {
    if (!this.systemCache) {
      const rows = await this.db.category.findMany({
        where: { userId: null, isArchived: false },
        orderBy: { name: 'asc' },
      });
      this.systemCache = rows.map((c) => ({ id: c.id, name: c.name, kind: c.kind, isSystem: true }));
    }
    return this.systemCache;
  }
}
