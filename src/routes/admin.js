import crypto from 'node:crypto';
import { Router } from 'express';
import { passwordProblem, savePassword } from '../security.js';
import { logEvent } from '../sessions.js';
import { makeFirstCode } from '../firstLogin.js';
import bcrypt from 'bcryptjs';
import { inTransaction, query } from '../db.js';
import { ROLES, isStaff, requireAdmin, requireAuth, requireConfirmed, requireSuperAdmin, wrap } from '../auth.js';
import {
  EMAIL_RE, STUDENT_SUBJECTS_SQL, checkClass, checkStudentId, ensureStudentId, newStudentLogin, setStudentId, USERNAME_RE, checkStudentChoices, choicesFromBody, currentPairs, loadProfile, setStudentSubjects,
} from '../users.js';

// Account management for admins and super admins.
//
//   super_admin  can do everything, and is the only role that can create, promote, change or delete admins
//                (and other super admins).
//   admin        can see every account and all activity, and manage teachers and students:
//                create them, approve or block them, edit them, reset passwords, move students between teachers.
//                Admins cannot touch admin or super admin accounts, cannot give anyone admin rights,
//                and cannot delete accounts (they can block them instead).
const router = Router();
router.use(requireAuth, requireAdmin);

const manageableRoles = (role) => (role === 'super_admin' ? ROLES : ['student', 'teacher']);
const canManage = (req, target) => manageableRoles(req.role).includes(target.role);

async function loadTarget(req, res) {
  const id = Number(req.params.id);
  const { rows } = await query('SELECT id, role, status FROM users WHERE id = $1', [id]);
  const target = rows[0];
  if (!target) {
    res.status(404).json({ error: 'Account not found.' });
    return null;
  }
  if (target.id === req.userId) {
    res.status(400).json({ error: 'Use the Account page to change your own account.' });
    return null;
  }
  if (!canManage(req, target)) {
    res.status(403).json({ error: 'Only a super admin can change admin accounts.' });
    return null;
  }
  return target;
}

// Subject ids from ids or codes, e.g. [1, "9618"].
async function subjectIds(values) {
  const list = (Array.isArray(values) ? values : [values]).filter((v) => v !== undefined && v !== null && v !== '').map(String);
  if (!list.length) return { ids: [] };
  const { rows } = await query('SELECT id, code FROM subjects WHERE id::text = ANY($1) OR code = ANY($1)', [list]);
  const known = new Set(rows.flatMap((r) => [String(r.id), r.code]));
  const unknown = list.filter((v) => !known.has(v));
  if (unknown.length) return { error: `Unknown subject: ${unknown.join(', ')}` };
  return { ids: [...new Set(rows.map((r) => r.id))] };
}

async function setTeacherSubjects(client, userId, ids) {
  await client.query('DELETE FROM teacher_subjects WHERE teacher_id = $1', [userId]);
  if (ids.length) {
    await client.query(
      'INSERT INTO teacher_subjects (teacher_id, subject_id) SELECT $1, unnest($2::int[])',
      [userId, ids],
    );
  }
}

// Headline numbers for the whole school.
router.get('/overview', wrap(async (req, res) => {
  const [roles, activity, assignments] = await Promise.all([
    query(`SELECT role, status, count(*)::int AS count FROM users GROUP BY role, status ORDER BY role, status`),
    query(`SELECT count(*)::int AS attempts_week, count(DISTINCT user_id)::int AS active_students_week
             FROM attempts a JOIN users u ON u.id = a.user_id AND u.role = 'student' WHERE a.created_at > now() - interval '7 days'`),
    query(`SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE due_at IS NULL OR due_at > now())::int AS open
             FROM assignments`),
  ]);
  res.json({ users: roles.rows, activity: activity.rows[0], assignments: assignments.rows[0] });
}));

// Every account. Filters: role, status, search (name, login name, email or class).
router.get('/users', wrap(async (req, res) => {
  const params = [];
  const where = ['true'];
  const add = (sql, value) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };
  if (req.query.role) add('u.role = ?', String(req.query.role));
  if (req.query.status) add('u.status = ?', String(req.query.status));
  if (req.query.search) {
    add('(u.name ILIKE ? OR u.username ILIKE ? OR u.student_id ILIKE ? OR u.email ILIKE ? OR u.class_name ILIKE ?)', `%${String(req.query.search).trim()}%`);
  }
  const { rows } = await query(
    `SELECT u.id, u.username, u.student_id, u.name, u.email, u.role, u.status, u.grade, u.class_name, u.subject_id, u.teacher_id,
            u.created_at, u.approved_at, u.last_seen_at, u.id_login, u.pin_hash IS NOT NULL AS has_pin, coalesce(ss.subjects, '[]') AS subjects,
            ss.subject_name, ss.teacher_name, cb.name AS created_by_name,
            coalesce((SELECT json_agg(json_build_object('id', ts.subject_id, 'name', ss.name) ORDER BY ss.name)
                        FROM teacher_subjects ts JOIN subjects ss ON ss.id = ts.subject_id
                       WHERE ts.teacher_id = u.id), '[]') AS teaches,
            (SELECT count(DISTINCT st.student_id)::int FROM student_subjects st WHERE st.teacher_id = u.id) AS student_count
       FROM users u
       LEFT JOIN LATERAL (${STUDENT_SUBJECTS_SQL('u')}) ss ON true
       LEFT JOIN users cb ON cb.id = u.created_by
      WHERE ${where.join(' AND ')}
      ORDER BY array_position($${params.length + 1}::text[], u.role) DESC, u.name`,
    [...params, ROLES],
  );
  const roles = manageableRoles(req.role);
  res.json({
    users: rows.map((u) => ({ ...u, can_manage: u.id !== req.userId && roles.includes(u.role) })),
    manageable_roles: roles,
  });
}));

// Create an account.
// { role, name, username, email?, password, subjects?: [...] (teachers: ids or codes; students: [{ subject_id, teacher_id }]),
//   grade, class_name (students) }
router.post('/users', wrap(async (req, res) => {
  const role = String(req.body.role || '');
  if (!ROLES.includes(role)) return res.status(400).json({ error: `Role must be one of: ${ROLES.join(', ')}.` });
  if (!manageableRoles(req.role).includes(role)) return res.status(403).json({ error: 'Only a super admin can create admin accounts.' });

  // A student gets a student ID (typed in, or a new one); their login name defaults to it.
  const student = role === 'student' ? await newStudentLogin(req.body) : null;
  if (student?.error) return res.status(400).json({ error: student.error });
  const name = String(req.body.name || '').trim();
  const username = student?.username ?? String(req.body.username || '').trim().toLowerCase();
  const email = String(req.body.email || '').trim().toLowerCase() || null;
  // A student logs in with their name and ID, so a password is optional.
  const password = String(req.body.password || (student ? crypto.randomBytes(24).toString('base64url') : ''));
  if (!name) return res.status(400).json({ error: 'Enter a name.' });
  if (!USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Login name must be 3–30 characters: letters, numbers, dots, dashes or underscores.' });
  }
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, or leave it empty.' });
  const weak = passwordProblem(password, { name, username });
  if (weak) return res.status(400).json({ error: weak });
  if (isStaff(role) && !req.confirmed) return requireConfirmed(req, res);

  let className = '';
  let choices = null;
  if (role === 'student') {
    choices = await checkStudentChoices(req.body.grade, choicesFromBody(req.body));
    if (choices.error) return res.status(400).json({ error: choices.error });
    const cls = await checkClass(req.body.class_name, choices.grade);
    if (cls.error) return res.status(400).json({ error: cls.error });
    className = cls.class_name;
  }
  const subjects = role === 'teacher' ? await subjectIds(req.body.subjects) : { ids: [] };
  if (subjects.error) return res.status(400).json({ error: subjects.error });

  const taken = await query(
    'SELECT 1 FROM users WHERE lower(username) = $1 OR lower(student_id) = $1 OR ($2::text IS NOT NULL AND lower(email) = $2)',
    [username, email],
  );
  if (taken.rowCount) return res.status(409).json({ error: 'That login name or email is already used.' });

  const hash = await bcrypt.hash(password, 10);
  const id = await inTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO users (name, username, email, password_hash, role, status, approved_at, grade, class_name, created_by, student_id, id_login)
       VALUES ($1, $2, $3, $4, $5, 'approved', now(), $6, $7, $8, $9, $5 = 'student') RETURNING id`,
      [name, username, email, hash, role, choices?.grade ?? null, className, req.userId, student?.student_id ?? null],
    );
    if (role === 'teacher') await setTeacherSubjects(client, rows[0].id, subjects.ids);
    if (choices) await setStudentSubjects(client, rows[0].id, choices.pairs);
    return rows[0].id;
  });
  res.status(201).json({ user: await loadProfile(id) });
}));

// Edit an account: { name?, email?, status?, grade?, class_name?, subjects? (students: [{ subject_id, teacher_id }]; teachers: ids) }
router.patch('/users/:id', wrap(async (req, res) => {
  const target = await loadTarget(req, res);
  if (!target) return;
  const current = await loadProfile(target.id);

  const name = req.body.name === undefined ? current.name : String(req.body.name).trim();
  const email = req.body.email === undefined ? current.email : (String(req.body.email).trim().toLowerCase() || null);
  const status = req.body.status === undefined ? current.status : String(req.body.status);
  if (!name) return res.status(400).json({ error: 'Name cannot be empty.' });
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, or leave it empty.' });
  if (!['pending', 'approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  if (email && email !== current.email) {
    const clash = await query('SELECT 1 FROM users WHERE id <> $1 AND lower(email) = $2', [target.id, email]);
    if (clash.rowCount) return res.status(409).json({ error: 'Another account already uses that email.' });
  }

  let { class_name: className, grade } = current;
  let pairs = null;
  if (target.role === 'student') {
    const wanted = choicesFromBody(req.body);
    if (wanted !== undefined || req.body.grade !== undefined) {
      const choices = await checkStudentChoices(req.body.grade ?? grade, wanted ?? currentPairs(current));
      if (choices.error) return res.status(400).json({ error: choices.error });
      grade = choices.grade;
      pairs = choices.pairs;
    }
    if (req.body.class_name !== undefined) {
      const cls = await checkClass(req.body.class_name, grade);
      if (cls.error) return res.status(400).json({ error: cls.error });
      className = cls.class_name;
    }
  }
  // student_id: a new ID for a student; approving a student without one gives them one.
  let studentId = null;
  if (target.role === 'student' && req.body.student_id !== undefined) {
    const typed = await checkStudentId(req.body.student_id, target.id);
    if (typed.error) return res.status(400).json({ error: typed.error });
    studentId = typed.student_id;
  }
  const subjects = target.role === 'teacher' && req.body.subjects !== undefined ? await subjectIds(req.body.subjects) : null;
  if (subjects?.error) return res.status(400).json({ error: subjects.error });

  await inTransaction(async (client) => {
    await client.query(
      `UPDATE users SET name = $2, email = $3, status = $4, class_name = $5, grade = $6,
              approved_at = CASE WHEN $4 = 'approved' THEN coalesce(approved_at, now()) ELSE NULL END
        WHERE id = $1`,
      [target.id, name, email, status, className, grade],
    );
    if (subjects) await setTeacherSubjects(client, target.id, subjects.ids);
    if (pairs) await setStudentSubjects(client, target.id, pairs);
    if (studentId) await setStudentId(client, target.id, studentId);
    if (status === 'approved') await ensureStudentId(client, target.id);
  });
  res.json({ user: await loadProfile(target.id) });
}));

// Change someone's role: { role }. Admins can switch accounts between student and teacher;
// only a super admin can make or unmake admins and super admins.
router.post('/users/:id/role', wrap(async (req, res) => {
  const target = await loadTarget(req, res);
  if (!target) return;
  const role = String(req.body.role || '');
  if (!ROLES.includes(role)) return res.status(400).json({ error: `Role must be one of: ${ROLES.join(', ')}.` });
  if (!manageableRoles(req.role).includes(role)) return res.status(403).json({ error: 'Only a super admin can give admin rights.' });
  if (!req.confirmed) return requireConfirmed(req, res);

  await inTransaction(async (client) => {
    await client.query(
      `UPDATE users SET role = $2, created_by = $3,
              status = CASE WHEN $2 = 'student' THEN status ELSE 'approved' END,
              approved_at = CASE WHEN $2 = 'student' THEN approved_at ELSE coalesce(approved_at, now()) END
        WHERE id = $1`,
      [target.id, role, req.userId],
    );
    // Only teachers (and staff) teach subjects.
    if (role === 'student') await client.query('DELETE FROM teacher_subjects WHERE teacher_id = $1', [target.id]);
  });
  await logEvent(target.id, 'role', req, req.userId);
  res.json({ user: await loadProfile(target.id) });
}));

// Set a new password for someone who forgot theirs: { password }
router.post('/users/:id/password', wrap(async (req, res) => {
  const target = await loadTarget(req, res);
  if (!target) return;
  const password = String(req.body.password || '');
  const weak = passwordProblem(password, target);
  if (weak) return res.status(400).json({ error: weak });
  if (target.role !== 'student' && !req.confirmed) return requireConfirmed(req, res);
  await savePassword(target.id, password);
  await logEvent(target.id, 'password_reset', req, req.userId);
  res.json({ ok: true });
}));

// Teachers and their first login. The codes themselves are shown once, when they are made.
router.get('/first-logins', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.name, u.username, u.last_seen_at, CASE WHEN u.first_code_until > now() THEN u.first_code_until END AS code_until,
            (SELECT coalesce(array_agg(s.name ORDER BY s.name), '{}') FROM teacher_subjects ts JOIN subjects s ON s.id = ts.subject_id WHERE ts.teacher_id = u.id) AS subjects
       FROM users u WHERE u.role = 'teacher' AND u.status = 'approved' ORDER BY u.last_seen_at IS NOT NULL, u.name`);
  res.json({ teachers: rows });
}));

// A code with which this teacher chooses a (new) password: { code, until }
router.post('/users/:id/first-code', wrap(async (req, res) => {
  const target = await loadTarget(req, res);
  if (!target) return;
  if (target.role !== 'teacher') return res.status(400).json({ error: 'First-login codes are for teachers.' });
  if (!req.confirmed) return requireConfirmed(req, res);
  const made = await makeFirstCode(target.id);
  if (!made) return res.status(409).json({ error: 'This account is blocked. Approve it first.' });
  await logEvent(target.id, 'first_code', req, req.userId);
  res.status(201).json(made);
}));

// Permanently delete an account and everything it owns. Super admins only; admins block accounts instead.
router.delete('/users/:id', requireSuperAdmin, requireConfirmed, wrap(async (req, res) => {
  const target = await loadTarget(req, res);
  if (!target) return;
  await query('DELETE FROM users WHERE id = $1', [target.id]);
  res.json({ deleted: true });
}));

// Subjects. The level follows from the Cambridge syllabus code: codes starting with 0 are IGCSE, the rest
// AS & A Level. A new subject has no past-paper questions until a question bank is loaded for it, but students
// and teachers can be linked to it straight away.
const SUBJECT_CODE_RE = /^[0-9]{4}$/;

function readSubject(body, current = {}) {
  const code = body.code === undefined ? current.code : String(body.code).trim();
  const name = body.name === undefined ? current.name : String(body.name).trim();
  if (!SUBJECT_CODE_RE.test(code || '')) return { error: 'The subject code is the 4-digit Cambridge syllabus code, e.g. 0625.' };
  if (!name) return { error: 'Enter the subject name, e.g. Physics IGCSE (0625).' };
  return { code, name };
}

router.get('/subjects', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT s.id, s.code, s.name, s.level, s.all_grades,
            (SELECT count(*)::int FROM papers p WHERE p.subject_id = s.id AND NOT p.hidden) AS papers,
            (SELECT count(*)::int FROM questions q JOIN papers p ON p.number = q.paper WHERE p.subject_id = s.id AND NOT p.hidden) AS questions,
            (SELECT count(*)::int FROM student_subjects ss JOIN users u ON u.id = ss.student_id
              WHERE ss.subject_id = s.id AND u.status <> 'rejected') AS students,
            coalesce((SELECT json_agg(json_build_object('id', t.id, 'name', t.name) ORDER BY t.name)
                        FROM teacher_subjects ts JOIN users t ON t.id = ts.teacher_id WHERE ts.subject_id = s.id), '[]') AS teachers
       FROM subjects s ORDER BY s.level DESC, s.name`,
  );
  res.json({ subjects: rows });
}));

router.post('/subjects', wrap(async (req, res) => {
  const s = readSubject(req.body);
  if (s.error) return res.status(400).json({ error: s.error });
  const clash = await query('SELECT 1 FROM subjects WHERE code = $1', [s.code]);
  if (clash.rowCount) return res.status(409).json({ error: `There is already a subject with code ${s.code}.` });
  const { rows } = await query('INSERT INTO subjects (code, name) VALUES ($1, $2) RETURNING id, code, name, level, all_grades', [s.code, s.name]);
  res.status(201).json({ subject: rows[0] });
}));

// { name?, code? }. The code of a subject with past papers stays fixed: the question bank is loaded by code.
router.patch('/subjects/:id', wrap(async (req, res) => {
  const { rows: [current] } = await query(
    'SELECT s.*, (SELECT count(*)::int FROM papers p WHERE p.subject_id = s.id AND NOT p.hidden) AS papers FROM subjects s WHERE s.id = $1',
    [Number(req.params.id)],
  );
  if (!current) return res.status(404).json({ error: 'Subject not found.' });
  const s = readSubject(req.body, current);
  if (s.error) return res.status(400).json({ error: s.error });
  if (s.code !== current.code) {
    if (current.papers) return res.status(400).json({ error: 'This subject has past papers, so its code cannot change.' });
    const clash = await query('SELECT 1 FROM subjects WHERE code = $1 AND id <> $2', [s.code, current.id]);
    if (clash.rowCount) return res.status(409).json({ error: `There is already a subject with code ${s.code}.` });
  }
  const { rows } = await query('UPDATE subjects SET code = $2, name = $3 WHERE id = $1 RETURNING id, code, name, level, all_grades', [current.id, s.code, s.name]);
  res.json({ subject: rows[0] });
}));

// Only a subject with no past papers and no students can be removed; its teachers simply stop teaching it.
router.delete('/subjects/:id', wrap(async (req, res) => {
  const { rows: [s] } = await query(
    `SELECT s.id, s.name,
            (SELECT count(*)::int FROM papers p WHERE p.subject_id = s.id AND NOT p.hidden) AS papers,
            (SELECT count(*)::int FROM uploads u WHERE u.subject_id = s.id) AS uploads,
            (SELECT count(*)::int FROM student_subjects ss WHERE ss.subject_id = s.id) AS students
       FROM subjects s WHERE s.id = $1`,
    [Number(req.params.id)],
  );
  if (!s) return res.status(404).json({ error: 'Subject not found.' });
  if (s.papers) return res.status(409).json({ error: `${s.name} has past papers, so it cannot be removed.` });
  if (s.uploads) return res.status(409).json({ error: `Teachers made their own questions for ${s.name}, so it cannot be removed.` });
  if (s.students) return res.status(409).json({ error: `${s.students} student${s.students === 1 ? '' : 's'} take ${s.name}. Take them off it first.` });
  await query('DELETE FROM subjects WHERE id = $1', [s.id]);
  res.json({ deleted: true });
}));

export default router;
