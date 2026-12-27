import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

/**
 * Private on-disk store for generated reports. Keys are random; files are
 * 0600 inside per-user 0700 directories; nothing is ever served over HTTP -
 * files leave the server only as WhatsApp media uploads.
 */
export class ReportFileStore {
  private readonly root: string;

  constructor(dir: string) {
    this.root = resolve(dir);
  }

  async put(userId: string, ext: 'xlsx' | 'pdf' | 'json', data: Buffer): Promise<string> {
    if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error('invalid user id');
    const dir = join(this.root, userId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const key = `${userId}/${randomBytes(16).toString('hex')}.${ext}`;
    await writeFile(this.path(key), data, { mode: 0o600, flag: 'wx' });
    return key;
  }

  async get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.path(key));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  async deleteUser(userId: string): Promise<void> {
    if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error('invalid user id');
    await rm(join(this.root, userId), { recursive: true, force: true });
  }

  /** Resolves a key and refuses anything that escapes the root (path traversal). */
  private path(key: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f]{32}\.(xlsx|pdf|json)$/.test(key)) throw new Error('invalid storage key');
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error('invalid storage key');
    return p;
  }
}
