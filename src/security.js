import bcrypt from 'bcryptjs';
import { query } from './db.js';

// Password rules, kept short so students can follow them: 8+ characters, not only numbers, and not something
// a classmate would guess first. Returns an error message, or null when the password is fine.
const COMMON = new Set(['password', 'passw0rd', 'parol', 'qwerty', 'qwertyuiop', 'asdfghjkl', 'iloveyou', 'welcome', 'letmein',
  'student', 'teacher', 'school', 'dombit', 'nextlevel', 'uzbekistan', 'tashkent', 'abc', 'abcd', 'abcdefgh', 'admin']);

export function passwordProblem(password, { name = '', username = '' } = {}) {
  if (password.length < 8) return 'Password must be at least 8 characters.';
  // bcrypt ignores everything after 72 bytes.
  if (Buffer.byteLength(password) > 72) return 'Password is too long. Use at most 72 characters.';
  if (/^\d+$/.test(password)) return 'Add some letters to your password: only numbers is too easy to guess.';
  if (new Set(password.toLowerCase()).size < 4) return 'That password is too easy to guess. Use more different characters.';
  // "Aziza2010!" is still just the name: compare without the numbers and symbols.
  const letters = (s) => String(s).toLowerCase().replace(/[^\p{L}]/gu, '');
  const base = letters(password);
  const own = [username, name, ...String(name).split(/\s+/)].map(letters).filter((s) => s.length > 2);
  if (own.includes(base)) return 'Do not use your own name as your password.';
  if (COMMON.has(base) || COMMON.has(password.toLowerCase())) return 'That password is too easy to guess. Try a few words together, e.g. three things you can see.';
  return null;
}

// A student's PIN: 4 digits, and not one a classmate would try first. Guessing is slowed down by countLoginAttempt.
export function pinProblem(pin, studentId = '') {
  if (!/^\d{4}$/.test(pin)) return 'The PIN must be 4 digits.';
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  const pattern = steps.every((s) => s === steps[0] && Math.abs(s) <= 1) || pin.slice(0, 2) === pin.slice(2);
  if (pattern) return 'That PIN is too easy to guess. Do not use 1234, 1111 or 1212.';
  if (String(studentId).endsWith(pin)) return 'Do not use the end of your DIS number as your PIN.';
  return null;
}

// Saves a PIN, or clears it with null so that the student chooses a new one at the next login. Every session of the
// student ends. With onlyIfEmpty nothing is saved when there is a PIN already. Returns the new token_version, or null.
export async function savePin(userId, pin, { onlyIfEmpty = false } = {}) {
  const { rows } = await query(
    `UPDATE users SET pin_hash = $2, token_version = token_version + 1
      WHERE id = $1 AND (NOT $3 OR pin_hash IS NULL) RETURNING token_version`,
    [userId, pin === null ? null : await bcrypt.hash(pin, 10), onlyIfEmpty],
  );
  if (!rows[0]) return null;
  await clearLoginAttempts(`user:${userId}`);
  return rows[0].token_version;
}

// Takes as long as checking a real password, so the answer time does not show whether an account exists.
const DUMMY_HASH = bcrypt.hashSync('no account has this password', 10);
export const passwordMatches = (password, hash) => bcrypt.compare(password, hash || DUMMY_HASH).then((ok) => ok && Boolean(hash));

// Saves a new password, signs the account out everywhere (see token_version in auth.js) and lifts a login pause.
// Returns the new token_version. A password reset by staff also disconnects Google, so that nobody who got into
// the account keeps a way back in; keepGoogle is for people changing their own password.
export async function savePassword(userId, password, { keepGoogle = false } = {}) {
  const { rows } = await query(
    `UPDATE users SET password_hash = $2, token_version = token_version + 1,
            google_sub = CASE WHEN $3 THEN google_sub END WHERE id = $1 RETURNING token_version`,
    [userId, await bcrypt.hash(password, 10), keepGoogle],
  );
  await clearLoginAttempts(`user:${userId}`);
  return rows[0].token_version;
}

// Login attempts per account: 5 tries, then a pause of 1, 2, 4, 8 and at most 15 minutes before each further try.
// Each try is counted before the password is checked, so sending many at once does not get around it.
// Returns 0 when the try is allowed, or the seconds left to wait.
export async function countLoginAttempt(key) {
  const { rows } = await query(
    `INSERT INTO login_attempts AS a (key, tries) VALUES ($1, 1)
     ON CONFLICT (key) DO UPDATE SET
       tries = CASE WHEN a.last_at < now() - interval '1 hour' THEN 1 ELSE a.tries + 1 END,
       last_at = now(),
       locked_until = CASE WHEN a.last_at >= now() - interval '1 hour' AND a.tries + 1 >= 5
                           THEN now() + least(15, power(2, least(a.tries - 4, 4))) * interval '1 minute' END
     WHERE a.locked_until IS NULL OR a.locked_until <= now()
     RETURNING tries`,
    [key],
  );
  if (rows[0]) return 0;
  const { rows: [row] } = await query(
    'SELECT ceil(extract(epoch FROM locked_until - now()))::int AS wait FROM login_attempts WHERE key = $1', [key],
  );
  return Math.max(1, row?.wait || 1);
}

export async function clearLoginAttempts(key) {
  await query("DELETE FROM login_attempts WHERE key = $1 OR last_at < now() - interval '1 day'", [key]);
}

// The visitor's address. The site is behind Cloudflare, which sends the real one in CF-Connecting-IP.
// null for a private address (a proxy or this computer): counting those would lock everybody out together.
function clientIp(req) {
  const ip = String(req.get('cf-connecting-ip') || req.ip || '').replace(/^::ffff:/, '');
  if (!ip || /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cde])/i.test(ip)) return null;
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

// Allows `max` requests per address in `minutes`. A whole school shares one address, so keep max generous:
// the limit per account above is the one that stops password guessing.
export function limitPerAddress(max, minutes, message) {
  let counts = new Map();
  let since = Date.now();
  return (req, res, next) => {
    if (Date.now() - since > minutes * 60000) {
      counts = new Map();
      since = Date.now();
    }
    const ip = clientIp(req);
    if (!ip) return next();
    const n = (counts.get(ip) || 0) + 1;
    counts.set(ip, n);
    if (n > max) return res.status(429).json({ error: message });
    next();
  };
}
