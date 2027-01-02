import crypto from 'node:crypto';
import { query } from './db.js';

// A teacher's first login. An admin makes a code that works once; with it the teacher sees their own name and chooses a
// password, so nobody else ever knows that password. Like a password reset, using it ends every other login of the account.
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L
const LENGTH = 10;
export const DAYS = 14;

const clean = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
const hash = (code) => crypto.createHmac('sha256', `first-login:${process.env.JWT_SECRET}`).update(clean(code)).digest('hex');

// A new code for a teacher; an earlier one stops working. The password they have now keeps working until the code is used.
export async function makeFirstCode(userId) {
  const code = Array.from({ length: LENGTH }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
  const { rows } = await query(
    `UPDATE users SET first_code_hash = $2, first_code_until = now() + $3 * interval '1 day'
      WHERE id = $1 AND role = 'teacher' AND status = 'approved' RETURNING first_code_until`, [userId, hash(code), DAYS]);
  return rows[0] ? { code: `${code.slice(0, 5)}-${code.slice(5)}`, until: rows[0].first_code_until } : null;
}

const USABLE = "first_code_hash = $1 AND first_code_until > now() AND role = 'teacher' AND status = 'approved'";

// A student's start code: 6 letters on a slip of paper from their teacher, needed once to choose a PIN. Without it a
// classmate who knows a name and a DIS number could take an account that nobody has opened yet. Tries are counted
// (routes/auth.js), so it may be shorter than a teacher's code, and it opens only the account it was made for.
export const START_DAYS = 30;
const startHash = (userId, code) => crypto.createHmac('sha256', `start-code:${process.env.JWT_SECRET}`).update(`${userId}:${clean(code)}`).digest('hex');

// New codes for students without a PIN: [{ id, code, until }]. Their earlier codes stop working.
export async function makeStartCodes(userIds) {
  const made = userIds.map((id) => ({ id, code: Array.from({ length: 6 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('') }));
  const { rows } = await query(
    `UPDATE users u SET first_code_hash = x.hash, first_code_until = now() + $3 * interval '1 day'
       FROM unnest($1::int[], $2::text[]) AS x(id, hash)
      WHERE u.id = x.id AND u.role = 'student' AND u.id_login AND u.pin_hash IS NULL AND u.status <> 'rejected'
      RETURNING u.id, u.first_code_until AS until`, [made.map((m) => m.id), made.map((m) => startHash(m.id, m.code)), START_DAYS]);
  const until = new Map(rows.map((r) => [r.id, r.until]));
  return made.filter((m) => until.has(m.id)).map((m) => ({ id: m.id, code: `${m.code.slice(0, 3)}-${m.code.slice(3)}`, until: until.get(m.id) }));
}

export async function startCodeOk(userId, code) {
  if (clean(code).length !== 6) return false;
  return (await query('SELECT 1 FROM users WHERE id = $1 AND first_code_hash = $2 AND first_code_until > now() AND pin_hash IS NULL', [userId, startHash(userId, code)])).rowCount === 1;
}

export async function findByFirstCode(code) {
  if (clean(code).length !== LENGTH) return null;
  const { rows } = await query(`SELECT id, name, username, role, status FROM users WHERE ${USABLE}`, [hash(code)]);
  return rows[0] || null;
}

// Takes the code out of use. False when somebody else used it a moment earlier.
export async function useFirstCode(code) {
  const { rowCount } = await query(`UPDATE users SET first_code_hash = NULL, first_code_until = NULL WHERE ${USABLE}`, [hash(code)]);
  return rowCount === 1;
}
