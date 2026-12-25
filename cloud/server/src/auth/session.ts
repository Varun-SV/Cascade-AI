// ─────────────────────────────────────────────
//  Cascade Cloud Server — Session Cookie
// ─────────────────────────────────────────────

import jwt from 'jsonwebtoken';
import type { Request, Response, NextFunction } from 'express';

export const SESSION_COOKIE_NAME = 'cascade_cloud_session';

// Pinned for the same reason as src/dashboard/auth.ts: a forged token must
// not be able to downgrade the verification algorithm.
const JWT_ALGORITHM = 'HS256' as const;
const SESSION_TTL = '30d';
/** Native (desktop/CLI) access tokens are short-lived; a refresh token renews
 *  them. Kept brief so revoking a device takes effect within the hour. */
const NATIVE_ACCESS_TTL = '1h';

export interface CloudSession {
  userId: string;
}

export function createSessionToken(session: CloudSession, secret: string): string {
  return jwt.sign(session, secret, { expiresIn: SESSION_TTL, algorithm: JWT_ALGORITHM });
}

/** Short-lived access token for a native client, carried as a Bearer header.
 *  `aud: 'native'` marks its origin; it verifies through the same path as a
 *  web session (same signer + claims), so every authed route accepts it. */
export function createNativeAccessToken(userId: string, secret: string): string {
  return jwt.sign({ userId, aud: 'native' }, secret, { expiresIn: NATIVE_ACCESS_TTL, algorithm: JWT_ALGORITHM });
}

export function verifySessionToken(token: string, secret: string): CloudSession | null {
  try {
    const decoded = jwt.verify(token, secret, { algorithms: [JWT_ALGORITHM] }) as CloudSession;
    if (!decoded || typeof decoded.userId !== 'string') return null;
    return { userId: decoded.userId };
  } catch {
    return null;
  }
}

/** Minimal Cookie-header parser — avoids pulling in cookie-parser for one cookie. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(value);
    } catch {
      out[key] = value;
    }
  }
  return out;
}

export function setSessionCookie(res: Response, token: string, secure: boolean): void {
  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearSessionCookie(res: Response, secure: boolean): void {
  res.clearCookie(SESSION_COOKIE_NAME, { httpOnly: true, secure, sameSite: 'lax', path: '/' });
}

export interface AuthedRequest extends Request {
  session?: CloudSession;
}

/**
 * Extract a Bearer token from an Authorization header, if present.
 *
 * Split on the first run of whitespace rather than matching the scheme and the
 * token with one regex. `/^Bearer\s+(.+)$/` reads as harmless, but `\s+` and
 * `.+` BOTH match a space: for a value that ultimately fails to match, the
 * engine has to try every way of splitting a long run of spaces between them,
 * which is quadratic in the header's length (CodeQL `js/polynomial-redos`).
 * This runs on every authenticated request, including the unauthenticated
 * attempts, so it is the one place a caller controls the input for free.
 * Indexing has no split to explore and is linear.
 *
 * Behaviour is unchanged: case-insensitive scheme, one-or-more whitespace
 * separator, surrounding whitespace trimmed, and a value carrying a CR/LF is
 * refused — the old `.` could not cross a newline either.
 */
export function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const trimmed = header.trim();
  const sep = trimmed.search(/\s/);
  if (sep === -1) return null;
  if (trimmed.slice(0, sep).toLowerCase() !== 'bearer') return null;
  const token = trimmed.slice(sep).trim();
  if (!token || token.includes('\n') || token.includes('\r')) return null;
  return token;
}

/**
 * Who a request is from, or null. Web clients present the session cookie; native (desktop/CLI)
 * clients present the same-shaped JWT as `Authorization: Bearer`. Either verifies through one path,
 * so every authed route serves both without changes.
 */
export function sessionOf(req: Pick<Request, 'headers'>, secret: string): CloudSession | null {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE_NAME] ?? bearerToken(req.headers.authorization);
  return token ? verifySessionToken(token, secret) : null;
}

export function sessionMiddleware(secret: string, required = true) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const session = sessionOf(req, secret);
    if (!session) {
      if (!required) { req.session = undefined; next(); return; }
      res.status(401).json({ error: 'Not signed in' });
      return;
    }

    req.session = session;
    next();
  };
}
