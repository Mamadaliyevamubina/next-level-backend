import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool, query } from '../db.js';
import { requireAuth, signToken, wrap } from '../auth.js';
import { countLoginAttempt, clearLoginAttempts, passwordMatches, passwordProblem, pinProblem, savePassword, savePin } from '../security.js';
import { verifyGoogleToken } from '../google.js';
import {
  EMAIL_RE, USERNAME_RE, addsNewTeacher, checkClass, checkStudentChoices, choicesFromBody, cleanSettings, currentPairs, inTransaction,
  loadProfile, setStudentSubjects,
} from '../users.js';

const router = Router();
router.use(requireAuth);

// Update name, login name, email, and (for students) grade, class and subjects:
// { name?, username?, email?, grade?, class_name?, subjects?: [{ subject_id, teacher_id }] }
// Adding a subject with a teacher who has not approved the student yet sends the account back for approval.
router.patch('/profile', wrap(async (req, res) => {
  const current = await loadProfile(req.userId);
  // Students on the school list log in with their name, so only staff change it.
  const name = req.body.name === undefined || current.id_login ? current.name : String(req.body.name).trim();
  const username = req.body.username === undefined ? current.username : String(req.body.username).trim().toLowerCase();
  const email = req.body.email === undefined ? current.email : (String(req.body.email).trim().toLowerCase() || null);

  if (!name) return res.status(400).json({ error: 'Name cannot be empty.' });
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Login name must be 3–30 characters: letters, numbers, dots, dashes or underscores.' });
  }
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, or leave it empty.' });

  const clash = await query(
    'SELECT lower(username) = $1 OR lower(student_id) = $1 AS same_username FROM users WHERE id <> $3 AND (lower(username) = $1 OR lower(student_id) = $1 OR ($2::text IS NOT NULL AND lower(email) = $2))',
    [username, email, req.userId],
  );
  if (clash.rowCount) {
    return res.status(409).json({ error: clash.rows[0].same_username ? 'That login name is already taken.' : 'Another account already uses that email.' });
  }

  let { class_name: className, grade, status } = current;
  let pairs = null;
  let needsApproval = false;
  if (current.role === 'student') {
    if (req.body.class_name !== undefined) {
      const cls = await checkClass(req.body.class_name, req.body.grade ?? grade);
      if (cls.error) return res.status(400).json({ error: cls.error });
      className = cls.class_name;
    }
    const wanted = choicesFromBody(req.body);
    if (wanted !== undefined || req.body.grade !== undefined) {
      const choices = await checkStudentChoices(req.body.grade ?? grade, wanted ?? currentPairs(current));
      if (choices.error) return res.status(400).json({ error: choices.error });
      grade = choices.grade;
      pairs = choices.pairs;
      if (addsNewTeacher(currentPairs(current), pairs)) {
        status = 'pending';
        needsApproval = true;
      }
    }
  }

  const joined = pairs?.find((p) => p.class_id);
  if (joined) className = (await query('SELECT name FROM classes WHERE id = $1', [joined.class_id])).rows[0].name;

  await inTransaction(pool, async (client) => {
    await client.query(
      `UPDATE users SET name = $2, username = $3, email = $4, class_name = $5, grade = $6,
              status = $7, approved_at = CASE WHEN $7 = 'pending' THEN NULL ELSE approved_at END
        WHERE id = $1`,
      [req.userId, name, username, email, className, grade, status],
    );
    if (pairs) await setStudentSubjects(client, req.userId, pairs);
  });
  res.json({ user: await loadProfile(req.userId), needsApproval });
}));

router.patch('/settings', wrap(async (req, res) => {
  const settings = cleanSettings(req.body.settings);
  await query('UPDATE users SET settings = settings || $2::jsonb WHERE id = $1', [req.userId, JSON.stringify(settings)]);
  res.json({ user: await loadProfile(req.userId) });
}));

router.post('/password', wrap(async (req, res) => {
  const current = String(req.body.current || '');
  const next = String(req.body.next || '');
  const { rows } = await query('SELECT name, username, password_hash FROM users WHERE id = $1', [req.userId]);
  if (!(await bcrypt.compare(current, rows[0].password_hash))) {
    return res.status(400).json({ error: 'Your current password is not right.' });
  }
  const weak = passwordProblem(next, rows[0]);
  if (weak) return res.status(400).json({ error: weak });
  // Every other device is signed out; this one goes on with the new token.
  const version = await savePassword(req.userId, next, { keepGoogle: true });
  res.json({ ok: true, token: signToken({ id: req.userId, token_version: version }) });
}));

// A student changes their own PIN: { current, next }
router.post('/pin', wrap(async (req, res) => {
  const { rows: [me] } = await query('SELECT student_id, pin_hash FROM users WHERE id = $1 AND id_login', [req.userId]);
  if (!me?.pin_hash) return res.status(400).json({ error: 'This account has no PIN.' });
  const key = `user:${req.userId}`;
  if (await countLoginAttempt(key)) return res.status(429).json({ error: 'Too many wrong tries. Wait a few minutes, then try again.' });
  if (!(await passwordMatches(String(req.body.current ?? ''), me.pin_hash))) return res.status(400).json({ error: 'Your current PIN is not right.' });
  await clearLoginAttempts(key);
  const next = String(req.body.next ?? '');
  const weak = pinProblem(next, me.student_id);
  if (weak) return res.status(400).json({ error: weak });
  const version = await savePin(req.userId, next);
  res.json({ ok: true, token: signToken({ id: req.userId, token_version: version }) });
}));

// Connects the person's Google account, so they can log in with it. { credential, password }
// The password is asked again: a computer left logged in must not let someone add their own Google account.
router.post('/google', wrap(async (req, res) => {
  const key = `google:${req.userId}`;
  if (await countLoginAttempt(key)) return res.status(429).json({ error: 'Too many wrong tries. Wait a few minutes, then try again.' });
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.userId]);
  if (!(await bcrypt.compare(String(req.body.password || ''), rows[0].password_hash))) {
    return res.status(400).json({ error: 'Your password is not right.' });
  }
  await clearLoginAttempts(key);
  const sub = await verifyGoogleToken(req.body.credential);
  if (!sub) return res.status(400).json({ error: 'Google sign-in did not work. Try again.' });
  try {
    await query('UPDATE users SET google_sub = $2 WHERE id = $1', [req.userId, sub]);
  } catch (err) {
    if (err.code !== '23505') throw err;
    return res.status(400).json({ error: 'That Google account is already connected to another account here.' });
  }
  res.json({ user: await loadProfile(req.userId) });
}));

router.delete('/google', wrap(async (req, res) => {
  await query('UPDATE users SET google_sub = NULL WHERE id = $1', [req.userId]);
  res.json({ user: await loadProfile(req.userId) });
}));

// Deletes the account and all its answers. Needs the password as confirmation.
router.delete('/', wrap(async (req, res) => {
  const { rows } = await query('SELECT password_hash, role FROM users WHERE id = $1', [req.userId]);
  if (!(await bcrypt.compare(String(req.body.password || ''), rows[0].password_hash))) {
    return res.status(400).json({ error: 'Password is not right.' });
  }
  if (rows[0].role !== 'student') {
    return res.status(400).json({ error: 'Teacher accounts can only be removed by the administrator.' });
  }
  await query('DELETE FROM users WHERE id = $1', [req.userId]);
  res.json({ deleted: true });
}));

export default router;
