import { Router } from 'express';
import { inTransaction, query } from '../db.js';
import { isStaff, requireAuth, requireConfirmed, requireTeacher, wrap } from '../auth.js';
import { clearLoginAttempts, ownPasswordOk, passwordProblem, paused, pinProblem, savePassword, savePin } from '../security.js';
import { logEvent, renewSession } from '../sessions.js';
import * as twoStep from '../twoStep.js';
import { verifyGoogleToken } from '../google.js';
import {
  EMAIL_RE, USERNAME_RE, addsNewTeacher, checkClass, checkStudentChoices, choicesFromBody, cleanSettings, currentPairs, loadProfile, setStudentSubjects,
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

  // Both can be typed at login, so a stolen login must not be able to change them. (Students on the list use neither.)
  const loginChanges = !current.id_login && (username !== current.username || email !== (current.email || null));
  if (loginChanges && !req.confirmed) return requireConfirmed(req, res);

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

  await inTransaction(async (client) => {
    await client.query(
      `UPDATE users SET name = $2, username = $3, email = $4, class_name = $5, grade = $6,
              status = $7, approved_at = CASE WHEN $7 = 'pending' THEN NULL ELSE approved_at END
        WHERE id = $1`,
      [req.userId, name, username, email, className, grade, status],
    );
    if (pairs) await setStudentSubjects(client, req.userId, pairs);
  });
  if (loginChanges) await logEvent(req.userId, 'login_name', req);
  res.json({ user: await loadProfile(req.userId), needsApproval });
}));

router.patch('/settings', wrap(async (req, res) => {
  const settings = cleanSettings(req.body.settings);
  await query('UPDATE users SET settings = settings || $2::jsonb WHERE id = $1', [req.userId, JSON.stringify(settings)]);
  res.json({ user: await loadProfile(req.userId) });
}));

router.post('/password', wrap(async (req, res) => {
  if (!(await ownPasswordOk(req, res, req.body.current, 'Your current password is not right.'))) return;
  const next = String(req.body.next || '');
  const { rows: [me] } = await query('SELECT name, username, id_login FROM users WHERE id = $1', [req.userId]);
  if (me.id_login) return res.status(400).json({ error: 'This account logs in with a PIN.' });
  const weak = passwordProblem(next, me);
  if (weak) return res.status(400).json({ error: weak });
  // Every other device is logged out; this one goes on with a new token.
  await savePassword(req.userId, next, { keepLogins: true });
  await logEvent(req.userId, 'password', req);
  res.json({ ok: true, token: await renewSession(req) });
}));

// A student changes their own PIN: { current, next }
router.post('/pin', wrap(async (req, res) => {
  const { rows: [me] } = await query('SELECT student_id, pin_hash FROM users WHERE id = $1 AND id_login', [req.userId]);
  if (!me?.pin_hash) return res.status(400).json({ error: 'This account has no PIN.' });
  if (!(await ownPasswordOk(req, res, req.body.current, 'Your current PIN is not right.'))) return;
  const next = String(req.body.next ?? '');
  const weak = pinProblem(next, me.student_id);
  if (weak) return res.status(400).json({ error: weak });
  await savePin(req.userId, next);
  await logEvent(req.userId, 'pin', req);
  res.json({ ok: true, token: await renewSession(req) });
}));

// Where this account is logged in, and what happened to its security lately.
router.get('/security', wrap(async (req, res) => {
  const { rows: sessions } = await query(
    `SELECT s.id, s.device, s.shared, s.created_at, s.last_seen_at, s.id = $2 AS current
       FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE u.id = $1 AND s.token_version = u.token_version ORDER BY s.id = $2 DESC, s.last_seen_at DESC`,
    [req.userId, req.sessionId],
  );
  const { rows: events } = await query(
    `SELECT e.kind, e.device, e.at, CASE WHEN e.actor_id <> e.user_id THEN a.name END AS by
       FROM security_events e LEFT JOIN users a ON a.id = e.actor_id WHERE e.user_id = $1 ORDER BY e.id DESC LIMIT 20`,
    [req.userId],
  );
  const { rows: [me] } = await query('SELECT totp_enc IS NOT NULL AS on, cardinality(backup_codes) AS codes FROM users WHERE id = $1', [req.userId]);
  res.json({ sessions, events, two_step: { allowed: req.role !== 'student', on: me.on, codes: me.codes, advised: isStaff(req.role) } });
}));

// Log out one device, or all the others.
router.delete('/sessions/:id', wrap(async (req, res) => {
  const id = /^\d{1,15}$/.test(req.params.id) ? req.params.id : 0;
  const { rowCount } = await query('DELETE FROM user_sessions WHERE id = $1 AND user_id = $2', [id, req.userId]);
  if (!rowCount) return res.status(404).json({ error: 'That device is already logged out.' });
  res.json({ ok: true });
}));
router.delete('/sessions', wrap(async (req, res) => {
  const { rowCount } = await query('DELETE FROM user_sessions WHERE user_id = $1 AND id <> $2', [req.userId, req.sessionId]);
  await logEvent(req.userId, 'logout_all', req);
  res.json({ ended: rowCount });
}));

// Two-step login, for teachers and admins: ask for a key, type it into an authenticator app, then send a code from it.
router.post('/two-step', requireTeacher, requireConfirmed, wrap(async (req, res) => {
  if (await twoStep.twoStepOn(req.userId)) return res.status(409).json({ error: 'Two-step login is already on.' });
  res.json({ key: await twoStep.begin(req.userId) });
}));
router.post('/two-step/on', requireTeacher, requireConfirmed, wrap(async (req, res) => {
  if (await paused(res, `code:${req.userId}`)) return;
  const codes = await twoStep.enable(req.userId, req.body.code);
  if (!codes) return res.status(400).json({ error: 'That code is not right. Check the key in the app and the time on your phone, then type the newest code.' });
  await clearLoginAttempts(`code:${req.userId}`);
  await logEvent(req.userId, 'two_step_on', req);
  res.json({ backup_codes: codes });
}));
// Needs a code as well, so that a stolen password is not enough to turn it off.
router.post('/two-step/off', requireConfirmed, wrap(async (req, res) => {
  if (await paused(res, `code:${req.userId}`)) return;
  if (!(await twoStep.checkCode(req.userId, req.body.code))) return res.status(400).json({ error: 'That code is not right, or it was already used. Wait for the next one.' });
  await clearLoginAttempts(`code:${req.userId}`);
  await twoStep.disable(req.userId);
  await logEvent(req.userId, 'two_step_off', req);
  res.json({ ok: true });
}));

// Connects the person's Google account, so they can log in with it. { credential, password }
// The password is asked again: a computer left logged in must not let someone add their own Google account.
router.post('/google', wrap(async (req, res) => {
  if (!(await ownPasswordOk(req, res, req.body.password, 'Your password is not right.'))) return;
  const sub = await verifyGoogleToken(req.body.credential);
  if (!sub) return res.status(400).json({ error: 'Google sign-in did not work. Try again.' });
  try {
    await query('UPDATE users SET google_sub = $2 WHERE id = $1', [req.userId, sub]);
  } catch (err) {
    if (err.code !== '23505') throw err;
    return res.status(400).json({ error: 'That Google account is already connected to another account here.' });
  }
  await logEvent(req.userId, 'google_on', req);
  res.json({ user: await loadProfile(req.userId) });
}));

router.delete('/google', requireConfirmed, wrap(async (req, res) => {
  await query('UPDATE users SET google_sub = NULL WHERE id = $1', [req.userId]);
  await logEvent(req.userId, 'google_off', req);
  res.json({ user: await loadProfile(req.userId) });
}));

// Deletes the account and all its answers. Needs the password as confirmation.
router.delete('/', wrap(async (req, res) => {
  if (!(await ownPasswordOk(req, res, req.body.password, 'Password is not right.'))) return;
  const { rows: [me] } = await query('SELECT id_login FROM users WHERE id = $1', [req.userId]);
  if (req.role !== 'student') return res.status(400).json({ error: 'Teacher accounts can only be removed by the administrator.' });
  if (me.id_login) return res.status(400).json({ error: 'The school made this account. Ask your teacher to remove it.' });
  await query('DELETE FROM users WHERE id = $1', [req.userId]);
  res.json({ deleted: true });
}));

export default router;
