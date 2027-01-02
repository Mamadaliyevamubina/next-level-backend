import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { inTransaction, query } from '../db.js';
import { requireAuth, requireConfirmed, requireSuperAdmin, wrap } from '../auth.js';
import { makeFirstCode } from '../firstLogin.js';
import { clearLoginAttempts, passwordMatches, paused } from '../security.js';
import { STUDENT_ID_RE, USERNAME_RE, YOUNG_SUBJECTS, fitsGrade, levelForGrade, setStudentSubjects } from '../users.js';

// Start the school again from a list: deletes every account, class, answer and message, then creates the
// teachers, classes and students in the list. Questions, notes and flashcards stay. The list is sent by the
// super admin from their own computer; it holds children's names, so it is never kept in the code.
//
// { subjects: [{ code, name }], teachers: [{ username, name, subjects: [code] }],
//   classes: [{ name, grade, teachers: { code: username }, students: [{ name, student_id }] }] }
const router = Router();
router.use(requireAuth, requireSuperAdmin);

const CONFIRM_WORDS = 'DELETE EVERYTHING';
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);

// Checks the whole list before anything is deleted. Returns { roster } or { error }.
async function readRoster(raw) {
  const open = new Set((await query('SELECT code FROM subjects WHERE all_grades')).rows.map((s) => s.code));
  const subjects = list(raw?.subjects).map((s) => ({ code: text(s?.code), name: text(s?.name) }));
  const teachers = list(raw?.teachers).map((t) => ({ username: text(t?.username).toLowerCase(), name: text(t?.name), subjects: list(t?.subjects).map(text) }));
  const classes = list(raw?.classes).map((c) => ({
    name: text(c?.name),
    grade: Number(c?.grade),
    teachers: Object.entries(c?.teachers || {}).map(([code, username]) => ({ code, username: text(username).toLowerCase() })),
    students: list(c?.students).map((s) => ({ name: text(s?.name), student_id: text(s?.student_id).toUpperCase() })),
  }));
  const twice = (values) => values.find((v, i) => values.indexOf(v) !== i);
  if (!subjects.length || !teachers.length || !classes.length) return { error: 'The list needs subjects, teachers and classes.' };
  for (const s of subjects) if (!/^\d{4}$/.test(s.code) || !s.name) return { error: `Subject ${s.code || s.name || '?'} needs a 4-digit code and a name.` };
  const codes = new Set(subjects.map((s) => s.code));
  for (const t of teachers) {
    if (!t.name || !USERNAME_RE.test(t.username)) return { error: `Teacher ${t.name || t.username || '?'} needs a name and a login name.` };
    if (!t.subjects.length || t.subjects.some((c) => !codes.has(c))) return { error: `${t.name} has a subject that is not in the list.` };
  }
  for (const c of classes) {
    const level = levelForGrade(c.grade);
    if (!c.name || c.name.length > 40 || !level) return { error: `Class ${c.name || '?'} needs a name and a grade from 4 to 12.` };
    if (!c.teachers.length) return { error: `Class ${c.name} has no teachers.` };
    if (c.students.length > 100) return { error: `Class ${c.name} has more than 100 students.` };
    for (const { code, username } of c.teachers) {
      if (!teachers.some((t) => t.username === username && t.subjects.includes(code))) return { error: `Class ${c.name}: no teacher ${username} for ${code}.` };
      if (!fitsGrade({ level: Object.keys(YOUNG_SUBJECTS).find((l) => YOUNG_SUBJECTS[l].code === code) || (code.startsWith('0') ? 'igcse' : 'alevel'), all_grades: open.has(code) }, c.grade)) return { error: `Class ${c.name}: ${code} is not a Grade ${c.grade} subject.` };
    }
    for (const s of c.students) {
      if (!s.name || !STUDENT_ID_RE.test(s.student_id)) return { error: `Class ${c.name}: ${s.name || s.student_id || 'a student'} needs a name and an ID.` };
    }
  }
  const logins = [...teachers.map((t) => t.username), ...classes.flatMap((c) => c.students.map((s) => s.student_id.toLowerCase()))];
  const same = twice(subjects.map((s) => s.code)) || twice(classes.map((c) => c.name.toLowerCase())) || twice(logins);
  if (same) return { error: `${same} is in the list twice.` };
  return { roster: { subjects, teachers, classes } };
}

// Easy to read out and type: no 0/o, 1/l/i.
const newPassword = () => Array.from({ length: 12 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[crypto.randomInt(31)]).join('').replace(/(.{4})(?=.)/g, '$1-');

// What is about to be deleted, for the confirmation screen.
router.get('/', wrap(async (req, res) => {
  const { rows: [counts] } = await query(
    `SELECT (SELECT count(*)::int FROM users WHERE id <> $1 AND role = 'student') AS students,
            (SELECT count(*)::int FROM users WHERE id <> $1 AND role = 'teacher') AS teachers,
            (SELECT count(*)::int FROM users WHERE id <> $1 AND role IN ('admin', 'super_admin')) AS admins,
            (SELECT count(*)::int FROM classes) AS classes, (SELECT count(*)::int FROM attempts) AS answers,
            (SELECT count(*)::int FROM assignments) AS assignments, (SELECT count(*)::int FROM class_messages) AS messages`,
    [req.userId],
  );
  res.json({ counts });
}));

// A copy of the school's records to keep. Without password hashes, so it is a record, not a way to undo.
router.get('/copy', requireConfirmed, wrap(async (req, res) => {
  const tables = ['classes', 'teacher_subjects', 'student_subjects', 'assignments', 'assignment_questions', 'assignment_students',
    'attempts', 'mock_answers', 'bookmarks', 'card_progress', 'class_messages', 'class_message_reports', 'class_chat_mutes'];
  const copy = { made_at: new Date().toISOString() };
  copy.users = (await query(
    `SELECT id, name, username, email, role, status, student_id, grade, class_name, subject_id, teacher_id, created_at, approved_at, last_seen_at
       FROM users ORDER BY id`)).rows;
  for (const t of tables) copy[t] = (await query(`SELECT * FROM ${t}`)).rows;
  res.json(copy);
}));

// { roster, confirm: 'DELETE EVERYTHING', password }. All or nothing: a problem part-way leaves the old data as it was.
router.post('/', wrap(async (req, res) => {
  if (req.body.confirm !== CONFIRM_WORDS) return res.status(400).json({ error: `Type ${CONFIRM_WORDS} to confirm.` });
  const { roster, error } = await readRoster(req.body.roster);
  if (error) return res.status(400).json({ error });

  const { rows: [me] } = await query('SELECT username, password_hash FROM users WHERE id = $1', [req.userId]);
  if (await paused(res, `user:${req.userId}`)) return;
  if (!(await passwordMatches(String(req.body.password || ''), me.password_hash))) return res.status(403).json({ error: 'That is not your password.' });
  await clearLoginAttempts(`user:${req.userId}`);
  if (roster.teachers.some((t) => t.username === me.username.toLowerCase())) {
    return res.status(409).json({ error: `${me.username} is your own login name. Give that teacher a different one.` });
  }

  const logins = await Promise.all(roster.teachers.map(async (t) => {
    const password = newPassword();
    return { ...t, password, hash: await bcrypt.hash(password, 10) };
  }));
  const noPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10); // nobody knows it: students use their ID
  const students = roster.classes.reduce((n, c) => n + c.students.length, 0);

  await inTransaction(async (client) => {
    await client.query('LOCK TABLE users, classes IN SHARE ROW EXCLUSIVE MODE');
    // Answers, bookmarks, assignments, messages and links to subjects go with the accounts and classes.
    await client.query('DELETE FROM classes');
    await client.query('DELETE FROM assignments');
    await client.query('DELETE FROM users WHERE id <> $1', [req.userId]);
    for (const t of ['attempts', 'bookmarks', 'card_progress', 'student_subjects', 'teacher_subjects']) await client.query(`DELETE FROM ${t}`);
    await client.query('DELETE FROM login_attempts');

    const subjectId = {};
    for (const s of roster.subjects) {
      await client.query('INSERT INTO subjects (code, name) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING', [s.code, s.name]);
      subjectId[s.code] = (await client.query('SELECT id FROM subjects WHERE code = $1', [s.code])).rows[0].id;
    }
    const teacherId = {};
    for (const t of logins) {
      const { rows } = await client.query(
        `INSERT INTO users (name, username, password_hash, role, status, approved_at, created_by)
         VALUES ($1, $2, $3, 'teacher', 'approved', now(), $4) RETURNING id`, [t.name, t.username, t.hash, req.userId]);
      teacherId[t.username] = rows[0].id;
      for (const code of t.subjects) await client.query('INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [rows[0].id, subjectId[code]]);
    }
    for (const c of roster.classes) {
      const pairs = [];
      for (const { code, username } of c.teachers) {
        const { rows } = await client.query(
          'INSERT INTO classes (name, grade, teacher_id, subject_id, capacity) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [c.name, c.grade, teacherId[username], subjectId[code], Math.max(30, c.students.length)]);
        pairs.push({ subject_id: subjectId[code], teacher_id: teacherId[username], class_id: rows[0].id });
      }
      for (const s of c.students) {
        const { rows } = await client.query(
          `INSERT INTO users (name, username, password_hash, role, status, approved_at, grade, class_name, created_by, student_id, id_login)
           VALUES ($1, lower($2), $3, 'student', 'approved', now(), $4, $5, $6, $2, true) RETURNING id`,
          [s.name, s.student_id, noPassword, c.grade, c.name, req.userId]);
        await setStudentSubjects(client, rows[0].id, pairs);
      }
    }
  });
  // The only time the passwords are shown: the database keeps just their hashes.
  res.status(201).json({
    students, classes: roster.classes.length,
    teachers: logins.map((t) => ({ name: t.name, username: t.username, password: t.password, classes: roster.classes.filter((c) => c.teachers.some((x) => x.username === t.username)).map((c) => c.name) })),
  });
}));

// Give whole classes a teacher for one more subject, e.g. Business for 9A and 9B: every student of those classes
// takes the subject from now on. Nothing is deleted.
// { subject_id, classes: ['9A', '9B'], teacher_id } or, for a new teacher, { subject_id, classes, name, username }.
router.post('/teacher', wrap(async (req, res) => {
  const bad = (error, status = 400) => res.status(status).json({ error });
  const names = [...new Set(list(req.body.classes).map(text).filter(Boolean))];
  if (!names.length) return bad('Choose at least one class.');
  const { rows: [subject] } = await query('SELECT id, name, level, all_grades FROM subjects WHERE id = $1', [Number(req.body.subject_id) || 0]);
  if (!subject) return bad('Choose a subject.');

  let teacher = null;
  const name = text(req.body.name);
  const username = text(req.body.username).toLowerCase();
  if (req.body.teacher_id) {
    const { rows } = await query(`SELECT id, name, username FROM users WHERE id = $1 AND role IN ('teacher', 'admin', 'super_admin') AND status = 'approved'`, [Number(req.body.teacher_id) || 0]);
    if (!rows[0]) return bad('That teacher does not exist.');
    [teacher] = rows;
  } else {
    if (!name) return bad("Enter the teacher's name.");
    if (!USERNAME_RE.test(username)) return bad('Login name must be 3–30 characters: letters, numbers, dots, dashes or underscores.');
    if ((await query('SELECT 1 FROM users WHERE lower(username) = $1 OR lower(student_id) = $1', [username])).rowCount) return bad('That login name is already taken.', 409);
  }

  const { rows: found } = await query(
    `SELECT min(name) AS name, max(grade) AS grade, bool_or(subject_id = $2) AS has_subject
       FROM classes WHERE lower(name) = ANY($1) GROUP BY lower(name) ORDER BY 1`, [names.map((n) => n.toLowerCase()), subject.id]);
  if (found.length !== names.length) return bad('One of those classes does not exist.', 404);
  for (const c of found) {
    if (c.has_subject) return bad(`${c.name} already has a teacher for ${subject.name}. Change it on the class instead.`, 409);
    if (c.grade && !fitsGrade(subject, c.grade)) return bad(`${subject.name} is not a Grade ${c.grade} subject.`);
  }

  const password = teacher ? null : newPassword();
  const hash = password && await bcrypt.hash(password, 10);
  let students = 0;
  await inTransaction(async (client) => {
    if (!teacher) {
      const { rows } = await client.query(
        `INSERT INTO users (name, username, password_hash, role, status, approved_at, created_by)
         VALUES ($1, $2, $3, 'teacher', 'approved', now(), $4) RETURNING id, name, username`, [name, username, hash, req.userId]);
      [teacher] = rows;
    }
    await client.query('INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [teacher.id, subject.id]);
    for (const c of found) {
      const { rows: pupils } = await client.query(`SELECT id FROM users WHERE role = 'student' AND status <> 'rejected' AND lower(class_name) = lower($1)`, [c.name]);
      const { rows: [row] } = await client.query(
        'INSERT INTO classes (name, grade, teacher_id, subject_id, capacity) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [c.name, c.grade, teacher.id, subject.id, Math.min(100, Math.max(30, pupils.length))]);
      // The new subject goes last in each student's list, after the ones they already take.
      await client.query(
        `INSERT INTO student_subjects (student_id, subject_id, teacher_id, class_id, position)
         SELECT u, $2, $3, $4, coalesce((SELECT max(position) + 1 FROM student_subjects WHERE student_id = u), 0) FROM unnest($1::int[]) u
         ON CONFLICT (student_id, subject_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id, class_id = EXCLUDED.class_id`,
        [pupils.map((p) => p.id), subject.id, teacher.id, row.id]);
      students += pupils.length;
    }
  });
  const first = password && await makeFirstCode(teacher.id);
  // first_code is the easy way in (src/firstLogin.js); password works too. Both are shown this once; password is null for a teacher who already had an account.
  res.status(201).json({ teacher: { name: teacher.name, username: teacher.username, password, first_code: first?.code, first_until: first?.until }, subject: subject.name, classes: found.map((c) => c.name), students });
}));

// Add the younger classes (grades 4 to 8), each with its students and its Computer Science teacher. Only adds: a class or
// student that exists already stops the whole list, so nothing is changed or doubled.
// { teachers: [{ key, teacher_id } or { key, name, username }], classes: [{ name, grade, teacher: key, students: [{ name, id }] }] }
router.post('/classes', requireConfirmed, wrap(async (req, res) => {
  const bad = (error, status = 400) => res.status(status).json({ error });
  const classes = list(req.body.classes).map((c) => ({
    name: text(c?.name), grade: Number(c?.grade), level: levelForGrade(Number(c?.grade)), teacher: text(c?.teacher),
    students: list(c?.students).map((s) => ({ name: text(s?.name), id: text(s?.id ?? s?.student_id).toUpperCase() })),
  }));
  if (!classes.length || classes.length > 60) return bad('The list has no classes, or too many.');
  const teachers = new Map();
  for (const t of list(req.body.teachers)) teachers.set(text(t?.key), { teacher_id: Number(t?.teacher_id) || null, name: text(t?.name), username: text(t?.username).toLowerCase() });
  for (const c of classes) {
    if (!c.name || c.name.length > 40 || !YOUNG_SUBJECTS[c.level]) return bad(`Class ${c.name || '?'} needs a name and a grade from 4 to 8.`);
    if (!teachers.has(c.teacher)) return bad(`Choose a teacher for class ${c.name}.`);
    if (!c.students.length || c.students.length > 100) return bad(`Class ${c.name} needs 1 to 100 students.`);
    const wrong = c.students.find((s) => !s.name || s.name.length > 100 || !STUDENT_ID_RE.test(s.id));
    if (wrong) return bad(`Class ${c.name}: ${wrong.name || wrong.id || 'a student'} needs a name and a DIS number.`);
  }
  const twice = (values) => values.find((v, i) => values.indexOf(v) !== i);
  const ids = classes.flatMap((c) => c.students.map((s) => s.id.toLowerCase()));
  const same = twice(classes.map((c) => c.name.toLowerCase())) || twice(ids);
  if (same) return bad(`${same.toUpperCase()} is in the list twice.`);
  for (const t of teachers.values()) {
    if (t.teacher_id) {
      if (!(await query("SELECT 1 FROM users WHERE id = $1 AND role IN ('teacher', 'admin', 'super_admin') AND status = 'approved'", [t.teacher_id])).rowCount) return bad('That teacher does not exist.');
    } else {
      if (!t.name || !USERNAME_RE.test(t.username)) return bad(`${t.name || 'A new teacher'} needs a name and a login name of 3–30 letters, numbers or dots.`);
      if ((await query('SELECT 1 FROM users WHERE lower(username) = $1 OR lower(student_id) = $1', [t.username])).rowCount || ids.includes(t.username)) return bad(`The login name ${t.username} is already taken.`, 409);
    }
  }
  if (twice([...teachers.values()].filter((t) => !t.teacher_id).map((t) => t.username))) return bad('Two new teachers have the same login name.');

  const noPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10); // nobody knows it: students use a PIN, teachers their first-login link
  const problem = await inTransaction(async (client) => {
    await client.query('LOCK TABLE users, classes IN SHARE ROW EXCLUSIVE MODE');
    const there = (await client.query('SELECT DISTINCT name FROM classes WHERE lower(name) = ANY($1) ORDER BY name', [classes.map((c) => c.name.toLowerCase())])).rows.map((r) => r.name);
    if (there.length) return `These classes are here already: ${there.join(', ')}. Nothing was added.`;
    const known = (await client.query('SELECT student_id FROM users WHERE lower(student_id) = ANY($1) OR lower(username) = ANY($1) ORDER BY 1', [ids])).rows.map((r) => r.student_id);
    if (known.length) return `${known.length} of these students have an account already, for example ${known[0]}. Nothing was added.`;
    const subjectId = {};
    for (const c of classes) {
      if (subjectId[c.level]) continue;
      const s = YOUNG_SUBJECTS[c.level];
      subjectId[c.level] = (await client.query('INSERT INTO subjects (code, name) VALUES ($1, $2) ON CONFLICT (code) DO UPDATE SET code = EXCLUDED.code RETURNING id', [s.code, s.name])).rows[0].id;
    }
    for (const t of teachers.values()) {
      if (t.teacher_id) continue;
      t.isNew = true;
      t.teacher_id = (await client.query(
        `INSERT INTO users (name, username, password_hash, role, status, approved_at, created_by)
         VALUES ($1, $2, $3, 'teacher', 'approved', now(), $4) RETURNING id`, [t.name, t.username, noPassword, req.userId])).rows[0].id;
    }
    for (const c of classes) {
      const pair = { subject_id: subjectId[c.level], teacher_id: teachers.get(c.teacher).teacher_id };
      await client.query('INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [pair.teacher_id, pair.subject_id]);
      const { rows: [row] } = await client.query(
        'INSERT INTO classes (name, grade, teacher_id, subject_id, capacity) VALUES ($1, $2, $3, $4, NULL) RETURNING id', // no limit of places: nobody signs up into these classes
        [c.name, c.grade, pair.teacher_id, pair.subject_id]);
      for (const s of c.students) {
        const { rows } = await client.query(
          `INSERT INTO users (name, username, password_hash, role, status, approved_at, grade, class_name, created_by, student_id, id_login)
           VALUES ($1, lower($2), $3, 'student', 'approved', now(), $4, $5, $6, $2, true) RETURNING id`,
          [s.name, s.id, noPassword, c.grade, c.name, req.userId]);
        await setStudentSubjects(client, rows[0].id, [{ ...pair, class_id: row.id }]);
      }
    }
    return null;
  });
  if (problem) return bad(problem, 409);
  const fresh = [];
  for (const t of teachers.values()) {
    if (!t.isNew) continue;
    const first = await makeFirstCode(t.teacher_id);
    fresh.push({ name: t.name, username: t.username, code: first.code, until: first.until });
  }
  res.status(201).json({ classes: classes.length, students: ids.length, teachers: fresh });
}));

export default router;
