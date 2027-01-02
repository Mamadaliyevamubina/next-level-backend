import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { inTransaction, pool, query } from '../db.js';
import { requireAuth, wrap } from '../auth.js';
import { googleClientId, verifyGoogleToken } from '../google.js';
import { PIN_PAUSE, clearLoginAttempts, limitPerAddress, ownPasswordOk, passwordMatches, passwordProblem, paused, pinProblem, savePassword, savePin } from '../security.js';
import { endSession, findSession, logEvent, sessionInfo, startSession } from '../sessions.js';
import { checkCode } from '../twoStep.js';
import { findByFirstCode, startCodeOk, useFirstCode } from '../firstLogin.js';
import { EMAIL_RE, SIGN_UP, PLACES_TAKEN_SQL, USERNAME_RE, YOUNG_SUBJECTS, checkClass, isYoung, checkStudentChoices, choicesFromBody, loadProfile, nameKey, setStudentSubjects, levelForGrade } from '../users.js';

const router = Router();

const loginLimit = limitPerAddress(300, 15, 'Too many log-ins from this network. Wait 15 minutes, then try again.');
const registerLimit = limitPerAddress(150, 60, 'Too many new accounts from this network. Try again in an hour, or ask your teacher.');

// True while the site has no admin or super admin yet: the login page then offers to create the first super admin.
async function needsSetup() {
  const { rowCount } = await query("SELECT 1 FROM users WHERE role IN ('admin', 'super_admin') LIMIT 1");
  return rowCount === 0;
}

router.get('/setup', wrap(async (req, res) => {
  res.json({ needsSetup: await needsSetup(), googleClientId: googleClientId() });
}));

// Creates the first super admin. Refused as soon as any admin or super admin exists.
router.post('/setup', wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const username = String(req.body.username || '').trim().toLowerCase();
  const email = String(req.body.email || '').trim().toLowerCase() || null;
  const password = String(req.body.password || '');
  if (!name) return res.status(400).json({ error: 'Enter your full name.' });
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Login name must be 3–30 characters: letters, numbers, dots, dashes or underscores.' });
  }
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, or leave it empty.' });
  const weak = passwordProblem(password, { name, username });
  if (weak) return res.status(400).json({ error: weak });

  // One transaction with a lock, so two people pressing "Create" at once cannot both become super admin.
  const client = await pool.connect();
  let id;
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
    const staff = await client.query("SELECT 1 FROM users WHERE role IN ('admin', 'super_admin') LIMIT 1");
    if (staff.rowCount) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'This site is already set up. Log in, or ask an admin for an account.' });
    }
    const taken = await client.query(
      'SELECT 1 FROM users WHERE lower(username) = $1 OR ($2::text IS NOT NULL AND lower(email) = $2)',
      [username, email],
    );
    if (taken.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'That login name or email is already used.' });
    }
    const { rows } = await client.query(
      `INSERT INTO users (name, username, email, password_hash, role, status, approved_at)
       VALUES ($1, $2, $3, $4, 'super_admin', 'approved', now()) RETURNING id`,
      [name, username, email, await bcrypt.hash(password, 10)],
    );
    id = rows[0].id;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  await sendLogin({ id }, req, res, 201);
}));

// Grades, subjects (with their level: igcse or alevel) and teachers for the sign-up form.
router.get('/options', wrap(async (req, res) => {
  // Anybody can open the sign-up page, so the younger classes are only told to staff.
  const session = await findSession((req.get('authorization') || '').replace(/^Bearer /, ''));
  const staff = Boolean(session?.role && session.role !== 'student');
  const subjects = await query('SELECT id, code, name, level, all_grades FROM subjects ORDER BY name');
  const teachers = await query(
    `SELECT t.id, t.name, array_agg(ts.subject_id ORDER BY ts.subject_id) AS subject_ids
       FROM users t JOIN teacher_subjects ts ON ts.teacher_id = t.id
      WHERE t.role IN ('teacher', 'admin', 'super_admin') AND t.status = 'approved'
      GROUP BY t.id, t.name ORDER BY t.name`,
  );
  const classes = await query(
    `SELECT c.id, c.name, c.grade, c.subject_id, c.teacher_id, t.name AS teacher_name, c.capacity,
            ${PLACES_TAKEN_SQL('c.id')} AS taken
       FROM classes c LEFT JOIN users t ON t.id = c.teacher_id ORDER BY c.grade NULLS LAST, c.name`,
  );
  res.json({
    grades: SIGN_UP, levels: Object.fromEntries(SIGN_UP.map((g) => [g, levelForGrade(g)])),
    subjects: subjects.rows.filter((s) => staff || !(s.level in YOUNG_SUBJECTS)), teachers: teachers.rows, classes: classes.rows.filter((c) => staff || !isYoung(c.grade)),
  });
}));

// Student sign-up. The account starts as "pending" until a teacher approves it.
// { name, username, email?, password, grade, class_name, subjects: [{ subject_id, teacher_id }, ...] }
router.post('/register', registerLimit, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const username = String(req.body.username || '').trim().toLowerCase();
  const email = String(req.body.email || '').trim().toLowerCase() || null;
  const password = String(req.body.password || '');
  const className = String(req.body.class_name || '').trim();

  if (!name) return res.status(400).json({ error: 'Enter your full name.', field: 'name' });
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Login name must be 3–30 characters: letters, numbers, dots, dashes or underscores.', field: 'username' });
  }
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, or leave it empty.' });
  const weak = passwordProblem(password, { name, username });
  if (weak) return res.status(400).json({ error: weak, field: 'password' });
  if (isYoung(Number(req.body.grade))) return res.status(400).json({ error: 'Students of grades 4 to 8 are added by their teacher. Log in with your name and DIS number.' });
  const choices = await checkStudentChoices(req.body.grade, choicesFromBody(req.body));
  if (choices.error) return res.status(400).json({ error: choices.error });
  // A student who joined a teacher's class is in that class; otherwise they name their school class.
  const joined = choices.pairs.find((p) => p.class_id);
  const cls = joined
    ? { class_name: (await query('SELECT name FROM classes WHERE id = $1', [joined.class_id])).rows[0].name }
    : await checkClass(className, choices.grade);
  if (cls.error) return res.status(400).json({ error: cls.error });

  const taken = await query(
    `SELECT lower(username) = $1 OR lower(student_id) = $1 AS same_username FROM users
      WHERE lower(username) = $1 OR lower(student_id) = $1 OR ($2::text IS NOT NULL AND lower(email) = $2)`,
    [username, email],
  );
  if (taken.rowCount) {
    return res.status(409).json(taken.rows.some((r) => r.same_username)
      ? { error: `The login name ${username} is already taken. Add a number or your class, e.g. ${username.slice(0, 26)}.${choices.grade}.`, field: 'username' }
      : { error: 'An account with that email already exists.', field: 'email' });
  }

  const hash = await bcrypt.hash(password, 10);
  const id = await inTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO users (name, username, email, password_hash, role, status, grade, class_name)
       VALUES ($1, $2, $3, $4, 'student', 'pending', $5, $6) RETURNING id`,
      [name, username, email, hash, choices.grade, cls.class_name],
    );
    await setStudentSubjects(client, rows[0].id, choices.pairs);
    return rows[0].id;
  });
  await sendLogin({ id }, req, res, 201);
}));

// Log in with student ID, login name or email, and password.
router.post('/login', loginLimit, wrap(async (req, res) => {
  const login = String(req.body.username || '').trim().toLowerCase().slice(0, 200);
  const password = String(req.body.password || '');
  const { rows } = await query(
    'SELECT id, password_hash, status, role, totp_enc IS NOT NULL AS two_step FROM users WHERE lower(student_id) = $1 OR lower(username) = $1 OR lower(email) = $1 ' +
    'ORDER BY (lower(student_id) = $1) DESC, (lower(username) = $1) DESC, id LIMIT 1',
    [login],
  );
  const user = rows[0];
  // Counted per account, so its ID, login name and email share the same tries. Names that do not exist
  // are counted too: otherwise a pause would show that an account is real.
  const key = user ? `user:${user.id}` : `name:${login}`;
  if (await paused(res, key, { help: ', or ask your teacher for a new password' })) return;
  if (!(await passwordMatches(password, user?.password_hash))) {
    if (user) await logEvent(user.id, 'wrong', req);
    return res.status(401).json({ error: 'Wrong student ID, login name or password.' });
  }
  await clearLoginAttempts(key);
  await finishLogin(user, req.body.as, req, res);
}));

// Students on the school's list log in with their full name, their school ID and a PIN they chose:
// { name, student_id } answers { next: 'new_pin' } (first login: choose one) or { next: 'pin' } (type it);
// the same with new_pin or pin logs in. IDs run in order and classmates know each other's names, so the PIN is the
// secret part. Wrong names and wrong PINs are counted apart, and each is paused after 5 tries: getting the name
// right must not give more tries at the PIN.
router.post('/student', loginLimit, wrap(async (req, res) => {
  const name = nameKey(String(req.body.name ?? '').slice(0, 200));
  const studentId = String(req.body.student_id ?? '').replace(/\s/g, '').toLowerCase().slice(0, 40);
  if (!name || !studentId) return res.status(400).json({ error: 'Write your full name and your DIS number.' });

  const { rows: [user] } = await query(
    `SELECT id, name, student_id, status, role, pin_hash FROM users
      WHERE role = 'student' AND id_login AND lower(student_id) = ANY($1)`,
    [/^\d+$/.test(studentId) ? [studentId, `dis${studentId}`] : [studentId]],
  );
  const nameTries = user ? `student-name:${user.id}` : `name:${studentId}`;
  if (await paused(res, nameTries)) return;
  if (!user || nameKey(user.name) !== name) {
    return res.status(401).json({ error: 'That name and DIS number do not match. Write your surname and first name as on the school list, or ask your teacher.' });
  }
  await clearLoginAttempts(nameTries);

  if (!user.pin_hash) {
    if (req.body.new_pin === undefined) return res.json({ next: 'new_pin' });
    const pin = String(req.body.new_pin);
    const codeTries = `start:${user.id}`;
    if (await paused(res, codeTries, { help: ', or ask your teacher for a new code' })) return;
    if (!(await startCodeOk(user.id, req.body.start_code))) {
      await logEvent(user.id, 'wrong', req);
      return res.status(401).json({ error: 'That start code does not work. Ask your teacher for the code on your slip of paper.', field: 'code' });
    }
    await clearLoginAttempts(codeTries);
    const weak = pinProblem(pin, user.student_id);
    if (weak) return res.status(400).json({ error: weak, field: 'pin' });
    if (user.status === 'rejected') return finishLogin(user, 'student', req, res);
    // Two people choosing at the same moment: the first one counts, the other is asked for the PIN.
    if (!(await savePin(user.id, pin, { onlyIfEmpty: true }))) return res.json({ next: 'pin' });
    await logEvent(user.id, 'pin_set', req);
    return finishLogin(user, 'student', req, res);
  }
  if (req.body.pin === undefined) return res.json({ next: 'pin' });
  if (await paused(res, `user:${user.id}`, { max: PIN_PAUSE, help: ', or ask your teacher to reset your PIN' })) return;
  if (!(await passwordMatches(String(req.body.pin), user.pin_hash))) {
    await logEvent(user.id, 'wrong', req);
    return res.status(401).json({ error: 'Wrong PIN. If you forgot it, ask your teacher to reset it.', field: 'pin' });
  }
  await clearLoginAttempts(`user:${user.id}`);
  await finishLogin(user, 'student', req, res);
}));

// A teacher's first login: { code } answers who it is for and what they teach; { code, password } saves the password they
// chose and logs them in. Codes are long enough that they cannot be guessed at this number of tries.
const firstLimit = limitPerAddress(60, 15, 'Too many tries from this network. Wait 15 minutes, then try again.');
router.post('/first', firstLimit, wrap(async (req, res) => {
  const user = await findByFirstCode(req.body.code);
  if (!user) return res.status(404).json({ error: 'This code does not work. It may be used already, or too old. Ask the school admin for a new one.', field: 'code' });
  if (req.body.password === undefined) {
    const { rows } = await query(
      `SELECT s.name AS subject, array_agg(c.name ORDER BY c.name) FILTER (WHERE c.id IS NOT NULL) AS classes
         FROM teacher_subjects ts JOIN subjects s ON s.id = ts.subject_id LEFT JOIN classes c ON c.subject_id = s.id AND c.teacher_id = ts.teacher_id
        WHERE ts.teacher_id = $1 GROUP BY s.id ORDER BY s.name`, [user.id]);
    return res.json({ name: user.name, username: user.username, subjects: rows });
  }
  const password = String(req.body.password);
  const weak = passwordProblem(password, user);
  if (weak) return res.status(400).json({ error: weak, field: 'password' });
  if (!(await useFirstCode(req.body.code))) return res.status(409).json({ error: 'This code was just used. Log in with your password.', field: 'code' });
  await savePassword(user.id, password);
  await logEvent(user.id, 'first_login', req);
  await finishLogin(user, 'teacher', req, res);
}));

// Log in with a Google account that was connected earlier (Account & settings). { credential, as? }
router.post('/google', loginLimit, wrap(async (req, res) => {
  const sub = await verifyGoogleToken(req.body.credential);
  if (!sub) return res.status(401).json({ error: 'Google sign-in did not work. Try again, or use your password.' });
  const { rows: [user] } = await query('SELECT id, status, role, totp_enc IS NOT NULL AS two_step FROM users WHERE google_sub = $1', [sub]);
  if (!user) {
    return res.status(404).json({ error: 'This Google account is not connected yet. Log in with your password once, then connect Google in Account & settings.' });
  }
  await finishLogin(user, req.body.as, req, res);
}));

// The checks every way of logging in shares, once we know who it is.
async function finishLogin(user, as, req, res) {
  if (user.status === 'rejected') {
    return res.status(403).json({ error: 'This account has been blocked. Speak to your teacher.' });
  }
  // The sign-in page asks "student or teacher?". Said only after the person has proved who they are.
  if (as === 'student' && user.role !== 'student') {
    return res.status(403).json({ error: 'This is a teacher account. Choose "Teacher" above.' });
  }
  if (as === 'teacher' && user.role === 'student') {
    return res.status(403).json({ error: 'This is a student account. Choose "Student" above.' });
  }
  // Two-step login: the website asks for the code and sends everything again with it. Codes have their own tries, so
  // knowing the password does not give more of them.
  if (user.two_step) {
    if (req.body.code === undefined) return res.json({ next: 'code' });
    const key = `code:${user.id}`;
    if (await paused(res, key)) return;
    if (!(await checkCode(user.id, req.body.code))) {
      await logEvent(user.id, 'wrong', req);
      return res.status(401).json({ error: 'That code is not right, or it was already used. Wait for the next one, then try again.', field: 'code' });
    }
    await clearLoginAttempts(key);
  }
  await query('UPDATE users SET last_seen_at = now() WHERE id = $1', [user.id]);
  await sendLogin(user, req, res);
}

// { shared: true } is "This is a shared computer": the login ends much sooner.
async function sendLogin({ id }, req, res, status = 200) {
  const shared = req.body.shared === true;
  const token = await startSession(id, req, { shared });
  const user = await loadProfile(id);
  res.status(status).json({ token, user, session: sessionInfo(user.role, shared) });
}

// Ends this login on the server, so its token is worth nothing from now on, even to somebody who copied it.
router.post('/logout', requireAuth, wrap(async (req, res) => {
  await endSession(req.sessionId);
  res.json({ ok: true });
}));

// "Type your password again" before an action that could do real harm (requireConfirmed). { password }
router.post('/confirm', requireAuth, wrap(async (req, res) => {
  if (!(await ownPasswordOk(req, res, req.body.password))) return;
  await query('UPDATE user_sessions SET confirmed_at = now() WHERE id = $1', [req.sessionId]);
  res.json({ ok: true });
}));

router.get('/me', requireAuth, wrap(async (req, res) => {
  await query('UPDATE users SET last_seen_at = now() WHERE id = $1', [req.userId]);
  res.json({ user: await loadProfile(req.userId), session: sessionInfo(req.role, req.shared) });
}));

export default router;
