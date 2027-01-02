import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';

export const SESSION_COOKIE = 'mm_admin';

/**
 * Stateless admin sessions: `<expiresAtMs>.<nonce>.<hmac>`.
 * The HMAC key is random per process, so a restart signs everyone out and a
 * leaked cookie is useless after the session lifetime or a restart.
 */
export class AdminSessions {
  private readonly key: Buffer;
  private readonly passwordDigest: Buffer;

  constructor(
    password: string,
    private readonly lifetimeMs: number,
    private readonly now: () => number = Date.now,
    key: Buffer = randomBytes(32),
  ) {
    this.key = key;
    this.passwordDigest = sha256(password);
  }

  /** Constant-time comparison (digests have equal length whatever the input). */
  checkPassword(candidate: string): boolean {
    return timingSafeEqual(sha256(candidate), this.passwordDigest);
  }

  issue(): { token: string; maxAgeMs: number } {
    const payload = `${this.now() + this.lifetimeMs}.${randomBytes(12).toString('base64url')}`;
    return { token: `${payload}.${this.sign(payload)}`, maxAgeMs: this.lifetimeMs };
  }

  verify(token: string | undefined): boolean {
    if (!token) return false;
    const i = token.lastIndexOf('.');
    if (i <= 0) return false;
    const payload = token.slice(0, i);
    const given = Buffer.from(token.slice(i + 1));
    const expected = Buffer.from(this.sign(payload));
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    const expiresAt = Number(payload.split('.')[0]);
    return Number.isFinite(expiresAt) && expiresAt > this.now();
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }
}

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return undefined;
}

export function setSessionCookie(res: Response, token: string, maxAgeMs: number, secure: boolean): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure,
    path: '/',
    maxAge: maxAgeMs,
  });
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'strict', secure, path: '/' });
}

/** Only same-site relative paths are followed after login (no open redirect). */
export function safeNext(next: unknown): string {
  return typeof next === 'string' && /^\/(?![/\\])[\w\-./?=&%]*$/.test(next) ? next : '/';
}

export function requireAdmin(sessions: AdminSessions): RequestHandler {
  return (req, res, next) => {
    if (sessions.verify(readCookie(req, SESSION_COOKIE))) return next();
    if (req.method === 'GET') {
      res.redirect(
        303,
        `/login${req.originalUrl === '/' ? '' : `?next=${encodeURIComponent(req.originalUrl)}`}`,
      );
      return;
    }
    res.status(401).type('text/plain').send('Sign in required');
  };
}
