import crypto from 'node:crypto';
import { query } from './db.js';
import { decrypt, encrypt } from './secrets.js';

// Two-step login for staff: after the password, a 6-digit code from an authenticator app (TOTP, RFC 6238: SHA-1,
// 30 seconds), or one of 8 backup codes that each work once.
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const PURPOSE = 'two-step';

function base32(buf) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  return bits.match(/.{1,5}/g).map((x) => ALPHABET[parseInt(x.padEnd(5, '0'), 2)]).join('');
}
function fromBase32(text) {
  const bits = [...text].map((c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)));
}

export function codeAt(key, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = crypto.createHmac('sha1', fromBase32(key)).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, '0');
}

export const currentStep = () => Math.floor(Date.now() / 30000);
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
// One step either side, for a phone whose clock is slightly off. Returns the step that matched, or 0.
const matchingStep = (key, code) => [0, -1, 1].map((d) => currentStep() + d).find((s) => same(codeAt(key, s), code)) || 0;

const tidy = (code) => String(code ?? '').toLowerCase().replace(/[\s-]/g, '');
const hashBackup = (userId, code) => crypto.createHash('sha256').update(`${userId}:${code}`).digest('hex');

export async function twoStepOn(userId) {
  const { rows: [u] } = await query('SELECT totp_enc IS NOT NULL AS on FROM users WHERE id = $1', [userId]);
  return Boolean(u?.on);
}

// A new key to type into the app. Nothing changes until enable() has seen a code made with it.
export async function begin(userId) {
  const key = base32(crypto.randomBytes(20));
  await query('UPDATE users SET totp_pending = $2 WHERE id = $1', [userId, encrypt(PURPOSE, key)]);
  return key;
}

// Turns it on and returns the backup codes (shown once), or null when the code is wrong.
export async function enable(userId, code) {
  const { rows: [u] } = await query('SELECT totp_pending FROM users WHERE id = $1 AND totp_enc IS NULL', [userId]);
  if (!u?.totp_pending) return null;
  const step = matchingStep(decrypt(PURPOSE, u.totp_pending), tidy(code));
  if (!step) return null;
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(5).toString('hex')); // 40 bits each
  await query('UPDATE users SET totp_enc = totp_pending, totp_pending = NULL, totp_last = $2, backup_codes = $3 WHERE id = $1',
    [userId, step, codes.map((c) => hashBackup(userId, c))]);
  return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
}

export const disable = (userId) => query("UPDATE users SET totp_enc = NULL, totp_pending = NULL, backup_codes = '{}' WHERE id = $1", [userId]);

// Each code works once: the UPDATE only succeeds the first time, even for two requests at the same moment.
export async function checkCode(userId, typed) {
  const code = tidy(typed);
  const { rows: [u] } = await query('SELECT totp_enc FROM users WHERE id = $1', [userId]);
  if (!u?.totp_enc) return false;
  if (/^\d{6}$/.test(code)) {
    const step = matchingStep(decrypt(PURPOSE, u.totp_enc), code);
    return Boolean(step) && (await query('UPDATE users SET totp_last = $2 WHERE id = $1 AND totp_last < $2', [userId, step])).rowCount === 1;
  }
  if (!/^[0-9a-f]{10}$/.test(code)) return false;
  return (await query('UPDATE users SET backup_codes = array_remove(backup_codes, $2) WHERE id = $1 AND $2 = ANY(backup_codes)',
    [userId, hashBackup(userId, code)])).rowCount === 1;
}
