import { CONFIRM_MINUTES, findSession } from './sessions.js';
import { isYoung } from './users.js';

// Lets Express 4 pass errors from async route handlers to the error handler.
export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Requests per account and minute. Far above what a person clicks; it stops a script from copying the whole site.
const MAX_PER_MINUTE = 300;
let counts = new Map();
let minute = 0;
function tooMany(userId) {
  const now = Math.floor(Date.now() / 60000);
  if (now !== minute) { counts = new Map(); minute = now; }
  const n = (counts.get(userId) || 0) + 1;
  counts.set(userId, n);
  return n > MAX_PER_MINUTE;
}

// Rejects the request unless it carries the token of a login that is still open: "Authorization: Bearer <token>".
// The account is re-read every time, so approving, blocking or logging out takes effect at once.
export const requireAuth = wrap(async (req, res, next) => {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in.' });
  const s = await findSession(token);
  if (!s) return res.status(401).json({ error: 'This login has ended. Please log in again.' });
  if (s.expired) return res.status(401).json({ error: 'You were logged out because this login was not used for a while. Please log in again.' });
  if (s.status === 'rejected') return res.status(401).json({ error: 'This account has been blocked. Speak to your teacher.' });
  if (tooMany(s.id)) return res.status(429).set('Retry-After', '60').json({ error: 'Too many requests. Wait a minute, then try again.' });
  req.userId = s.id;
  req.role = s.role;
  req.status = s.status;
  req.young = s.role === 'student' && isYoung(s.grade);
  req.sessionId = s.session_id;
  req.shared = s.shared;
  req.confirmed = s.confirmed;
  next();
});

// For actions that would do real harm from a computer left logged in, or with a stolen login: the password must have
// been typed in the last few minutes. The website asks for it (POST /api/auth/confirm) and sends the request again.
export function requireConfirmed(req, res, next) {
  if (!req.confirmed) return res.status(403).json({ error: `Type your password again to do this (it lasts ${CONFIRM_MINUTES} minutes).`, code: 'confirm' });
  next();
}

const OLDER_ONLY = /^\/api\/(chat|arena|leaderboard|profiles)$/i;

export function requireApproved(req, res, next) {
  if (req.status !== 'approved') {
    return res.status(403).json({ error: 'Your account is waiting for your teacher to approve it.', code: 'pending' });
  }
  // Grades 4 to 8 do not meet other students here: nobody can write to them, challenge them or see when they are online.
  if (req.young && OLDER_ONLY.test(req.baseUrl)) return res.status(403).json({ error: 'This page opens in grade 9.', code: 'young' });
  next();
}

// Roles from least to most powerful.
export const ROLES = ['student', 'teacher', 'admin', 'super_admin'];
export const isStaff = (role) => role === 'admin' || role === 'super_admin';

// Allows the request only for the listed roles.
const requireRole = (roles, message = 'You do not have permission to do that.') => (req, res, next) => {
  if (!roles.includes(req.role)) return res.status(403).json({ error: message });
  next();
};

// Teachers, plus admins and super admins (who can see every teacher's work).
export const requireTeacher = requireRole(['teacher', 'admin', 'super_admin'], 'Teachers only.');
export const requireAdmin = requireRole(['admin', 'super_admin'], 'Admins only.');
export const requireSuperAdmin = requireRole(['super_admin'], 'Super admins only.');

export function requireStudent(req, res, next) {
  if (req.role !== 'student') return res.status(403).json({ error: 'Students only.' });
  next();
}
