import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { pool, query } from '../db.js';
import { requireAuth, requireSuperAdmin, wrap } from '../auth.js';
import { clearLoginAttempts, countLoginAttempt, passwordMatches } from '../security.js';
import { STUDENT_ID_RE, USERNAME_RE, inTransaction, levelForGrade, setStudentSubjects } from '../users.js';

// Start the school again from a list: deletes every account, class, answer and message, then creates the
// teachers, classes and students in the list. Questions, notes and flashcards stay. The list is sent by the
// super admin from their own computer; it holds children's names, so it is never kept in the code.
//
// { subjects: [{ code, name }], teachers: [{ username, name, subjects: [code] }],
//   classes: [{ name, grade, teachers: { code: username }, students: [{ name, student_id }] }] }
const router = Router();
router.use(requireAuth, requireSuperAdmin);

export const CONFIRM_WORDS = 'DELETE EVERYTHING';
const text = (v) => (typeof v === 'string' ? v.trim() : '');
const list = (v) => (Array.isArray(v) ? v : []);

// Checks the whole list before anything is deleted. Returns { roster } or { error }.
export function readRoster(raw) {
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
    if (!c.name || c.name.length > 40 || !level) return { error: `Class ${c.name || '?'} needs a name and a grade from 9 to 12.` };
    if (!c.teachers.length) return { error: `Class ${c.name} has no teachers.` };
    if (c.students.length > 100) return { error: `Class ${c.name} has more than 100 students.` };
    for (const { code, username } of c.teachers) {
      if (!teachers.some((t) => t.username === username && t.subjects.includes(code))) return { error: `Class ${c.name}: no teacher ${username} for ${code}.` };
      if ((code.startsWith('0') ? 'igcse' : 'alevel') !== level) return { error: `Class ${c.name}: ${code} is not a Grade ${c.grade} subject.` };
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
router.get('/copy', wrap(async (req, res) => {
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
  const { roster, error } = readRoster(req.body.roster);
  if (error) return res.status(400).json({ error });

  const { rows: [me] } = await query('SELECT username, password_hash FROM users WHERE id = $1', [req.userId]);
  const wait = await countLoginAttempt(`user:${req.userId}`);
  if (wait) return res.status(429).json({ error: `Too many wrong tries. Wait ${Math.ceil(wait / 60)} minutes, then try again.` });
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

  await inTransaction(pool, async (client) => {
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

export default router;
