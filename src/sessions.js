import crypto from 'node:crypto';
import { query } from './db.js';

// Logins. The browser gets a long random token; the database keeps only its SHA-256, so the token cannot be forged
// (there is nothing to sign) and a copy of the database cannot be used to log in. Logging out deletes the row, which
// ends the login at once everywhere.

// How long a login lasts, in hours: `idle` without any use, and `max` in total. The more an account can do, the shorter.
const HOURS = {
  student: { idle: 48, max: 7 * 24 },
  teacher: { idle: 12, max: 7 * 24 },
  admin: { idle: 2, max: 12 },
  super_admin: { idle: 2, max: 12 },
};
const SHARED = { idle: 1, max: 8 }; // "This is a shared computer"
const MAX_SESSIONS = 10; // per account; the oldest is dropped
export const CONFIRM_MINUTES = 15;

const newToken = () => crypto.randomBytes(32).toString('base64url');
const hashOf = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function limitsFor(role, shared) {
  const base = HOURS[role] || HOURS.admin;
  return shared ? { idle: Math.min(base.idle, SHARED.idle), max: Math.min(base.max, SHARED.max) } : base;
}

// "Chrome on Windows": enough to recognise your own devices, without keeping a fingerprint or an address.
export function deviceName(req) {
  const ua = String(req.get('user-agent') || '');
  const browser = [[/Edg/, 'Edge'], [/OPR\/|Opera/, 'Opera'], [/YaBrowser/, 'Yandex Browser'], [/SamsungBrowser/, 'Samsung Internet'],
    [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']].find(([re]) => re.test(ua))?.[1] || 'Unknown browser';
  const system = [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/CrOS/, 'Chromebook'],
    [/Mac OS X|Macintosh/, 'Mac'], [/Linux/, 'Linux']].find(([re]) => re.test(ua))?.[1];
  return system ? `${browser} on ${system}` : browser;
}

export async function logEvent(userId, kind, req, actorId = null) {
  await query('INSERT INTO security_events (user_id, kind, device, actor_id) VALUES ($1, $2, $3, $4)', [userId, kind, deviceName(req), actorId]);
}

// Starts a login and returns its token. The caller has already checked who it is.
export async function startSession(userId, req, { shared = false } = {}) {
  const token = newToken();
  await query(
    `INSERT INTO user_sessions (user_id, token_hash, token_version, device, shared)
     SELECT id, $2, token_version, $3, $4 FROM users WHERE id = $1`,
    [userId, hashOf(token), deviceName(req), shared],
  );
  await query(
    `DELETE FROM user_sessions s USING users u WHERE u.id = $1 AND s.user_id = u.id
        AND (s.token_version <> u.token_version OR s.created_at < now() - interval '7 days'
             OR s.id NOT IN (SELECT id FROM user_sessions WHERE user_id = $1 ORDER BY id DESC LIMIT ${MAX_SESSIONS}))`,
    [userId],
  );
  await logEvent(userId, 'login', req);
  return token;
}

// The login a token belongs to, with its account; null when there is none, or { expired: true }.
export async function findSession(token) {
  if (!/^[\w-]{43}$/.test(token)) return null;
  const { rows: [s] } = await query(
    `SELECT s.id AS session_id, s.shared, u.id, u.role, u.status, u.grade,
            extract(epoch FROM now() - s.created_at)::float / 3600 AS age, extract(epoch FROM now() - s.last_seen_at)::float / 3600 AS idle,
            s.confirmed_at > now() - interval '${CONFIRM_MINUTES} minutes' AS confirmed
       FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.token_version = u.token_version`,
    [hashOf(token)],
  );
  if (!s) return null;
  const limits = limitsFor(s.role, s.shared);
  if (s.age > limits.max || s.idle > limits.idle) {
    await endSession(s.session_id);
    return { expired: true };
  }
  // Written at most once a minute, so reading pages does not cost a write each time.
  if (s.idle > 1 / 60) await query('UPDATE user_sessions SET last_seen_at = now() WHERE id = $1', [s.session_id]);
  return s;
}

export const endSession = (id) => query('DELETE FROM user_sessions WHERE id = $1', [id]);

// After a password or PIN change every login has ended (token_version). This device goes on, with a new token.
export async function renewSession(req) {
  const token = newToken();
  await query(
    `UPDATE user_sessions s SET token_hash = $2, token_version = u.token_version, confirmed_at = now(), last_seen_at = now()
       FROM users u WHERE s.id = $1 AND u.id = s.user_id`,
    [req.sessionId, hashOf(token)],
  );
  await query('DELETE FROM user_sessions WHERE user_id = $1 AND id <> $2', [req.userId, req.sessionId]);
  return token;
}

// What the website needs to log out by itself on a computer nobody is using.
export const sessionInfo = (role, shared) => ({ shared, idle_minutes: limitsFor(role, shared).idle * 60 });

export async function cleanUp() {
  await query("DELETE FROM user_sessions WHERE created_at < now() - interval '7 days'");
  await query("DELETE FROM security_events WHERE at < now() - interval '90 days'");
  await query("DELETE FROM login_attempts WHERE last_at < now() - interval '2 days' AND (locked_until IS NULL OR locked_until < now())");
  await query("DELETE FROM drawing_pictures WHERE created_at < now() - interval '30 days'");
  // Pictures sent to the Telegram bot: gone when they never got words, and a month after the request was answered for good.
  await query("DELETE FROM change_request_pictures WHERE request_id IS NULL AND created_at < now() - interval '1 day'");
  await query(`DELETE FROM change_request_pictures p USING change_requests r
    WHERE r.id = p.request_id AND r.status IN ('done', 'rejected', 'cancelled') AND r.decided_at < now() - interval '30 days'`);
  // Files a teacher sent but never approved.
  await query("DELETE FROM uploads WHERE approved_at IS NULL AND created_at < now() - interval '30 days'");
}
