import net from 'node:net';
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

// A student's PIN: 6 digits, and not one a classmate would try first. (PINs chosen before were 4 digits; those still
// work until they are changed.) Guessing is slowed down by countLoginAttempt.
export function pinProblem(pin, studentId = '') {
  if (!/^\d{6}$/.test(pin)) return 'The PIN must be 6 digits.';
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  const pattern = steps.every((s) => s === steps[0] && Math.abs(s) <= 1) || pin.slice(0, 3) === pin.slice(3)
    || pin.slice(0, 2).repeat(3) === pin || new Set(pin).size < 3;
  if (pattern) return 'That PIN is too easy to guess. Do not use 123456, 111111 or 121212.';
  if (String(studentId).endsWith(pin)) return 'Do not use your DIS number as your PIN.';
  const [a, b, c] = pin.match(/../g).map(Number);
  const date = (d, m, y) => d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 4 && y <= 17;
  if (date(a, b, c) || date(b, a, c) || date(c, b, a)) return 'That looks like a birthday. Classmates try those first, so choose another PIN.';
  return null;
}

// Saves a PIN, or clears it with null so that the student chooses a new one at the next login. Every session of the
// student ends. With onlyIfEmpty nothing is saved when there is a PIN already. Returns the new token_version, or null.
export async function savePin(userId, pin, { onlyIfEmpty = false } = {}) {
  const { rows } = await query(
    `UPDATE users SET pin_hash = $2, token_version = token_version + 1, first_code_hash = NULL, first_code_until = NULL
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

// Saves a new password, signs the account out everywhere (see src/sessions.js) and lifts a login pause.
// Returns the new token_version. A password reset by staff also disconnects Google and turns off
// two-step login, so that nobody who got into the account keeps a way back in, and a lost phone can be helped;
// keepLogins is for people changing their own password.
export async function savePassword(userId, password, { keepLogins = false } = {}) {
  const { rows } = await query(
    `UPDATE users SET password_hash = $2, token_version = token_version + 1,
            google_sub = CASE WHEN $3 THEN google_sub END, totp_enc = CASE WHEN $3 THEN totp_enc END,
            first_code_hash = NULL, first_code_until = NULL, totp_pending = NULL, backup_codes = CASE WHEN $3 THEN backup_codes ELSE '{}' END
      WHERE id = $1 RETURNING token_version`,
    [userId, await bcrypt.hash(password, 10), keepLogins],
  );
  await clearLoginAttempts(`user:${userId}`);
  return rows[0].token_version;
}

// Login attempts per account: 5 tries, then a pause before each further try that doubles from 1 minute up to `max`
// minutes. Only a right answer, or a day without tries, starts the count again. So a PIN can be guessed
// about 15 times in the first day and 3 times a day after that.
// Each try is counted before the password is checked, so sending many at once does not get around it.
// Returns 0 when the try is allowed, or the seconds left to wait.
export const PASSWORD_PAUSE = 60;
export const PIN_PAUSE = 8 * 60;
export async function countLoginAttempt(key, max = PASSWORD_PAUSE) {
  const { rows } = await query(
    `INSERT INTO login_attempts AS a (key, tries) VALUES ($1, 1)
     ON CONFLICT (key) DO UPDATE SET
       tries = CASE WHEN a.last_at < now() - interval '1 day' THEN 1 ELSE a.tries + 1 END,
       last_at = now(),
       locked_until = CASE WHEN a.last_at >= now() - interval '1 day' AND a.tries + 1 >= 5
                           THEN now() + least($2::int, power(2, least(a.tries - 4, 12))) * interval '1 minute' END
     WHERE a.locked_until IS NULL OR a.locked_until <= now()
     RETURNING tries`,
    [key, max],
  );
  if (rows[0]) return 0;
  const { rows: [row] } = await query(
    'SELECT ceil(extract(epoch FROM locked_until - now()))::int AS wait FROM login_attempts WHERE key = $1', [key],
  );
  return Math.max(1, row?.wait || 1);
}

// Counts a try and answers 429 when the account is paused: if (await paused(res, key)) return;
export async function paused(res, key, { max, help = '' } = {}) {
  const wait = await countLoginAttempt(key, max);
  if (!wait) return false;
  const n = wait > 5400 ? Math.ceil(wait / 3600) : Math.ceil(wait / 60);
  const unit = wait > 5400 ? 'hour' : 'minute';
  res.status(429).set('Retry-After', String(wait)).json({ error: `Too many wrong tries. Wait ${n} ${unit}${n === 1 ? '' : 's'}, then try again${help}.` });
  return true;
}

// The logged-in person types their own password (or PIN) again. Answers the request itself when it is wrong or paused.
export async function ownPasswordOk(req, res, typed, wrong = 'That password is not right.') {
  const { rows: [me] } = await query('SELECT id_login, password_hash, pin_hash FROM users WHERE id = $1', [req.userId]);
  const key = `user:${req.userId}`;
  if (await paused(res, key, { max: me.id_login ? PIN_PAUSE : PASSWORD_PAUSE })) return false;
  if (!(await passwordMatches(String(typed ?? ''), me.id_login ? me.pin_hash : me.password_hash))) {
    res.status(400).json({ error: wrong });
    return false;
  }
  await clearLoginAttempts(key);
  return true;
}

export async function clearLoginAttempts(key) {
  await query('DELETE FROM login_attempts WHERE key = $1', [key]);
}

// Cloudflare's own addresses (https://www.cloudflare.com/ips/). Only a request that came through one of them may say
// who the visitor is: anybody else could write any address into the CF-Connecting-IP header and dodge the limits.
const cloudflare = new net.BlockList();
for (const range of ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14',
  '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32',
  '2a06:98c0::/29', '2c0f:f248::/32']) {
  const [address, bits] = range.split('/');
  cloudflare.addSubnet(address, Number(bits), address.includes(':') ? 'ipv6' : 'ipv4');
}
const PRIVATE = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cde])/i;
const cleanIp = (v) => { const ip = String(v || '').trim().replace(/^::ffff:/, ''); return net.isIP(ip) ? ip : ''; };

// The visitor's address, or null for a private one (a proxy or this computer): counting those would lock everybody out
// together. The host's own proxy adds the address it was reached from at the end of X-Forwarded-For.
export function clientIp(req) {
  const hop = cleanIp(String(req.get('x-forwarded-for') || '').split(',').pop()) || cleanIp(req.ip);
  const known = hop && !PRIVATE.test(hop) && !cloudflare.check(hop, net.isIPv6(hop) ? 'ipv6' : 'ipv4');
  const ip = known ? hop : cleanIp(req.get('cf-connecting-ip'));
  if (!ip || PRIVATE.test(ip)) return null;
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
