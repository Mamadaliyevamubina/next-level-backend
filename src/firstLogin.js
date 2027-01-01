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
