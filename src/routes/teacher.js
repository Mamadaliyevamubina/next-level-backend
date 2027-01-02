import crypto from 'node:crypto';
import { Router } from 'express';
import { FINISHED } from '../finished.js';
import { IS_THEIR_TEACHER, UNDECIDED } from '../left.js';
import { passwordProblem, savePassword, savePin } from '../security.js';
import { logEvent } from '../sessions.js';
import bcrypt from 'bcryptjs';
import { inTransaction, query } from '../db.js';
import { isStaff, requireAuth, requireConfirmed, requireTeacher, wrap } from '../auth.js';
import { makeStartCodes } from '../firstLogin.js';
import * as stats from '../stats.js';
import { WATCH_DAYS, watchedDuels } from '../duels.js';
import { visiblePapers } from '../scope.js';
import { settleExpired } from '../mock.js';
import {
  EMAIL_RE, STUDENT_SUBJECTS_SQL, checkClass, checkNewLogin, checkStudentId, ensureStudentId, newStudentLogin, setStudentId, checkStudentChoices, currentPairs, loadProfile,
  setStudentSubjects,
} from '../users.js';

const router = Router();
router.use(requireAuth, requireTeacher);

// Teachers see the students who chose them for at least one subject; admins and super admins see every student.
export const scope = (req, alias = 's') => (isStaff(req.role)
  ? { sql: `${alias}.role = 'student'`, params: [] }
  : {
    sql: `${alias}.role = 'student' AND EXISTS (SELECT 1 FROM student_subjects tss WHERE tss.student_id = ${alias}.id AND tss.teacher_id = $1)`,
    params: [req.userId],
  });

export async function findStudent(req, id) {
  const { sql, params } = scope(req);
  const { rows } = await query(
    `SELECT s.id, s.username, s.student_id, s.name, s.email, s.status, s.grade, s.class_name, s.created_at, s.approved_at, s.last_seen_at, s.id_login, s.pin_hash IS NOT NULL AS has_pin,
            coalesce(ss.subjects, '[]') AS subjects, ss.subject_name, ss.teacher_name
       FROM users s
       LEFT JOIN LATERAL (${STUDENT_SUBJECTS_SQL('s')}) ss ON true
      WHERE ${sql} AND s.id = $${params.length + 1}`,
    [...params, id],
  );
  return rows[0] || null;
}

// Who asked whom for a duel, in what, and how it went. Students are not told that their teachers see this.
router.get('/duels', wrap(async (req, res) => {
  res.json({ days: WATCH_DAYS, duels: await watchedDuels(scope(req)) });
}));

// News for the pop-up after login: the teacher's own students (every student for admins), and homework of the last day.
router.get('/news', wrap(async (req, res) => {
  await settleExpired();
  const { sql, params } = scope(req);
  const n = params.length;
  const mine = '($1::boolean OR a.teacher_id = $2)';
  const [first, waiting, work, out, missed, ask] = await Promise.all([
    // Solved = full marks at the first try, as in the competition.
    query(
      `WITH week AS (
         SELECT s.id, s.name, s.class_name, count(*) FILTER (WHERE l.awarded >= l.marks)::int AS solved, sum(l.awarded)::int AS earned
           FROM first_attempts l JOIN users s ON s.id = l.user_id JOIN questions q ON q.id = l.question_id
          WHERE ${sql} AND s.status = 'approved' AND l.created_at >= date_trunc('week', now()) AND q.paper = ANY($${n + 1})
          GROUP BY s.id)
       SELECT id, name, class_name, solved FROM week
        WHERE solved > 0 AND (solved, earned) = (SELECT solved, earned FROM week ORDER BY solved DESC, earned DESC LIMIT 1)
        ORDER BY name`,
      [...params, await visiblePapers(req.userId, req.role)],
    ),
    query(`SELECT count(*)::int AS n FROM users s WHERE ${sql} AND s.status = 'pending'`, params),
    query(
      `SELECT a.id, a.title, count(*)::int AS students
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
        WHERE ${mine} AND ast.submitted_at > now() - interval '1 day' AND NOT (a.kind <> 'mock' AND a.review IS NULL AND a.teacher_id = $2)
        GROUP BY a.id ORDER BY max(ast.submitted_at) DESC LIMIT 5`,
      [isStaff(req.role), req.userId],
    ),
    query(
      `SELECT a.id, a.title, s.id AS student_id, s.name, ast.left_count
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id JOIN users s ON s.id = ast.student_id
        WHERE ${IS_THEIR_TEACHER('$1')} AND ast.left_at > now() - interval '1 day' AND ${UNDECIDED}
        ORDER BY ast.left_at DESC LIMIT 20`,
      [req.userId],
    ),
    // Work whose due date passed in the last day, with the number of students who did not finish it.
    query(
      `SELECT a.id, a.title, count(*)::int AS students
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
        WHERE ${mine} AND a.due_at BETWEEN now() - interval '1 day' AND now() AND NOT ${FINISHED}
        GROUP BY a.id ORDER BY a.due_at DESC LIMIT 5`,
      [isStaff(req.role), req.userId],
    ),
    // Homework that is in, and the teacher has not said whether they will check it.
    query(
      `SELECT a.id, a.title, count(*)::int AS students
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
        WHERE a.teacher_id = $1 AND a.kind <> 'mock' AND a.review IS NULL AND ast.submitted_at > now() - interval '14 days'
        GROUP BY a.id ORDER BY max(ast.submitted_at) DESC LIMIT 5`,
      [req.userId],
    ),
  ]);
  res.json({ first: first.rows, waiting: waiting.rows[0].n, handed_in: work.rows, disqualified: [], left: out.rows, unfinished: missed.rows, ask: ask.rows });
}));

// Every student with their headline numbers.
router.get('/students', wrap(async (req, res) => {
  const { sql, params } = scope(req);
  const { rows } = await query(
    `SELECT s.id, s.username, s.student_id, s.name, s.email, s.status, s.grade, s.class_name, s.created_at, s.last_seen_at, s.id_login, s.pin_hash IS NOT NULL AS has_pin,
            coalesce(ss.subjects, '[]') AS subjects, ss.subject_name, ss.teacher_name,
            coalesce(la.answered, 0) AS answered, coalesce(la.earned, 0) AS earned, coalesce(la.available, 0) AS available,
            coalesce(act.week, 0) AS week_attempts, act.last_attempt,
            coalesce(pp.papers, '[]') AS papers
       FROM users s
       LEFT JOIN LATERAL (${STUDENT_SUBJECTS_SQL('s')}) ss ON true
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS answered, sum(awarded)::int AS earned, sum(marks)::int AS available
           FROM first_attempts WHERE user_id = s.id
       ) la ON true
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE created_at > now() - interval '7 days')::int AS week, max(created_at) AS last_attempt
           FROM attempts WHERE user_id = s.id
       ) act ON true
       LEFT JOIN LATERAL (
         SELECT json_agg(json_build_object('paper', paper, 'label', label, 'earned', earned, 'available', available) ORDER BY paper) AS papers
           FROM (SELECT q.paper, p.label, sum(l.awarded)::int AS earned, sum(l.marks)::int AS available
                   FROM first_attempts l JOIN questions q ON q.id = l.question_id JOIN papers p ON p.number = q.paper
                  WHERE l.user_id = s.id GROUP BY q.paper, p.label) x
       ) pp ON true
      WHERE ${sql}
      ORDER BY CASE s.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, s.class_name, s.name`,
    params,
  );
  const papers = await query(
    `SELECT p.number, p.label, s.name AS subject_name FROM papers p LEFT JOIN subjects s ON s.id = p.subject_id
      WHERE p.number = ANY($1) ORDER BY p.number`,
    [await visiblePapers(req.userId, req.role)],
  );
  res.json({ students: rows, papers: papers.rows });
}));

// Class summaries and the topics the teacher's approved students lose most marks on.
router.get('/overview', wrap(async (req, res) => {
  const { sql, params } = scope(req);
  const classes = await query(
    `SELECT s.class_name,
            count(*)::int AS students,
            count(*) FILTER (WHERE s.status = 'pending')::int AS pending,
            coalesce(sum(la.earned), 0)::int AS earned, coalesce(sum(la.available), 0)::int AS available,
            coalesce(sum(la.answered), 0)::int AS answered
       FROM users s
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS answered, sum(awarded)::int AS earned, sum(marks)::int AS available
           FROM first_attempts WHERE user_id = s.id
       ) la ON s.status = 'approved'
      WHERE ${sql} AND s.status <> 'rejected'
      GROUP BY s.class_name ORDER BY s.class_name`,
    params,
  );
  const topics = await query(
    `SELECT q.paper, p.label AS paper_label, q.subtopic, count(DISTINCT l.user_id)::int AS students,
            sum(l.awarded)::int AS earned, sum(l.marks)::int AS available
       FROM first_attempts l
       JOIN users s ON s.id = l.user_id
       JOIN questions q ON q.id = l.question_id
       JOIN papers p ON p.number = q.paper
      WHERE ${sql} AND s.status = 'approved'
      GROUP BY q.paper, p.label, q.subtopic
     HAVING sum(l.marks) >= 3 AND sum(l.awarded) < sum(l.marks)
      ORDER BY sum(l.awarded)::float / sum(l.marks), sum(l.marks) DESC
      LIMIT 8`,
    params,
  );
  res.json({ classes: classes.rows, topics: topics.rows });
}));

// The classes this teacher teaches: one row per class and subject (a teacher can teach 12A both 9618 and 9701).
// Scores count only questions from that subject. Admins and super admins see every class.
router.get('/classes', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT coalesce(cl.name, s.class_name) AS class_name, sub.id AS subject_id, sub.code AS subject_code, sub.name AS subject_name, sub.level,
            count(*) FILTER (WHERE s.status = 'approved')::int AS students,
            count(*) FILTER (WHERE s.status = 'pending')::int AS pending,
            count(*) FILTER (WHERE s.status = 'approved' AND act.week)::int AS active_week,
            coalesce(sum(la.answered), 0)::int AS answered,
            coalesce(sum(la.earned), 0)::int AS earned, coalesce(sum(la.available), 0)::int AS available,
            array_agg(DISTINCT s.grade) FILTER (WHERE s.grade IS NOT NULL) AS grades
       FROM student_subjects ss
       JOIN users s ON s.id = ss.student_id AND s.role = 'student' AND s.status <> 'rejected'
       JOIN subjects sub ON sub.id = ss.subject_id
       LEFT JOIN classes cl ON cl.id = ss.class_id
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS answered, sum(l.awarded)::int AS earned, sum(l.marks)::int AS available
           FROM first_attempts l JOIN questions q ON q.id = l.question_id JOIN papers p ON p.number = q.paper
          WHERE l.user_id = s.id AND p.subject_id = ss.subject_id
       ) la ON s.status = 'approved'
       LEFT JOIN LATERAL (
         SELECT EXISTS (SELECT 1 FROM attempts a WHERE a.user_id = s.id AND a.created_at > now() - interval '7 days') AS week
       ) act ON true
      WHERE $1::boolean OR ss.teacher_id = $2
      GROUP BY 1, sub.id, sub.code, sub.name, sub.level
      ORDER BY sub.level DESC, sub.name, 1`,
    [isStaff(req.role), req.userId],
  );
  res.json({ classes: rows });
}));

// One student in detail: progress by paper and chapter, weak topics, and their recent answers.
router.get('/students/:id', wrap(async (req, res) => {
  const student = await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  const id = student.id;
  const course = await visiblePapers(id, 'student');
  const [totals, papers, chapters, weakest, recent, streak, activity, assignments] = await Promise.all([
    stats.totals(id, course), stats.byPaper(id, course), stats.byChapter(id, course), stats.weakest(id, 10),
    stats.recent(id, 25, true), stats.streak(id), stats.activity(id), stats.assignments(id, null, { id: req.userId, staff: isStaff(req.role) }),
  ]);
  res.json({ student, totals, papers, chapters, weakest, recent, streak, activity, assignments });
}));

// Approve, block or move a student back to pending.
router.post('/students/:id/status', wrap(async (req, res) => {
  const status = String(req.body.status || '');
  if (!['approved', 'rejected', 'pending'].includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  const student = await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  // An approved student gets a student ID if they have none (students who signed up themselves).
  const studentId = await inTransaction(async (client) => {
    await client.query(
      `UPDATE users SET status = $2, approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE NULL END WHERE id = $1`,
      [student.id, status],
    );
    if (status === 'approved') await ensureStudentId(client, student.id);
    return (await client.query('SELECT student_id FROM users WHERE id = $1', [student.id])).rows[0].student_id;
  });
  res.json({ id: student.id, status, student_id: studentId });
}));

const LETTER = "(q.answer_type = 'multiple-choice' AND btrim(q.final_answer) ~ '^[A-D]$')";

// The AI's feedback on students' answers, newest first: what each answer got right and wrong, which the
// students themselves do not see. Multiple choice is listed when it is right too, so the list shows how the students
// really do; `choice` counts all of it. ?unseen=1 lists only feedback the teacher has not marked as read.
router.get('/feedback', wrap(async (req, res) => {
  const { sql, params } = scope(req);
  const unseen = req.query.unseen === '1';
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 60));
  const { rows } = await query(
    `SELECT a.id, a.answer, a.awarded, a.marks, a.ai_feedback, a.created_at, a.feedback_seen_at, a.assignment_id, ${stats.TRY_NO},
            CASE WHEN ${LETTER} THEN btrim(q.final_answer) END AS right_letter,
            q.id AS question_id, q.label, q.subtopic, p.label AS paper_label, e.label AS exam_label,
            s.id AS student_id, s.name AS student_name, s.class_name
       FROM attempts a
       JOIN users s ON s.id = a.user_id
       JOIN questions q ON q.id = a.question_id
       JOIN papers p ON p.number = q.paper
       LEFT JOIN exam_papers e ON e.code = q.exam_code
      WHERE ${unseen ? 'a.ai_feedback IS NOT NULL AND a.feedback_seen_at IS NULL' : `(a.ai_feedback IS NOT NULL OR (a.marked_by = 'auto' AND ${LETTER}))`} AND ${sql}
      ORDER BY a.created_at DESC
      LIMIT ${limit}`,
    params,
  );
  const count = await query(
    `SELECT count(*)::int AS n FROM attempts a JOIN users s ON s.id = a.user_id
      WHERE a.ai_feedback IS NOT NULL AND a.feedback_seen_at IS NULL AND ${sql}`,
    params,
  );
  const choice = await query(
    `SELECT count(*)::int AS answered, count(*) FILTER (WHERE a.awarded >= a.marks)::int AS correct
       FROM first_attempts a JOIN users s ON s.id = a.user_id JOIN questions q ON q.id = a.question_id WHERE ${LETTER} AND ${sql}`,
    params,
  );
  res.json({ feedback: rows, unseen: count.rows[0].n, choice: choice.rows[0] });
}));

// Mark feedback as read: { ids: [...] }, or { all: true } for everything the teacher can see.
router.post('/feedback/seen', wrap(async (req, res) => {
  const { sql, params } = scope(req);
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 500) : [];
  if (!req.body.all && !ids.length) return res.status(400).json({ error: 'Nothing to mark as read.' });
  const { rowCount } = await query(
    `UPDATE attempts a SET feedback_seen_at = now()
       FROM users s
      WHERE s.id = a.user_id AND a.ai_feedback IS NOT NULL AND a.feedback_seen_at IS NULL AND ${sql}
        ${req.body.all ? '' : `AND a.id = ANY($${params.length + 1})`}`,
    req.body.all ? params : [...params, ids],
  );
  res.json({ marked: rowCount });
}));

// Adding and editing students. A teacher works with their own subjects only: a student they add takes the
// chosen subjects with them as the teacher, and editing changes only those subjects, never the ones the
// student has with other teachers. Admins manage every account from the Admin page.

// The subjects this teacher teaches, from a list of subject ids. Returns { ids } or { error }.
async function ownSubjects(req, list) {
  const ids = [...new Set((Array.isArray(list) ? list : []).map(Number).filter(Number.isInteger))];
  const { rows } = await query('SELECT subject_id FROM teacher_subjects WHERE teacher_id = $1', [req.userId]);
  const mine = new Set(rows.map((r) => r.subject_id));
  if (ids.some((id) => !mine.has(id))) return { error: 'You can only add students to subjects you teach.' };
  return { ids };
}

// { name, student_id?, password, grade, class_name, subjects: [subject_id, ...], username?, email? }
// The student is approved straight away: the teacher made the account. Without a student_id the site picks
// a 6-digit one. The student logs in with the ID and the password the teacher set.
router.post('/students', wrap(async (req, res) => {
  const student = await newStudentLogin(req.body);
  if (student.error) return res.status(400).json({ error: student.error });
  const login = await checkNewLogin({
    ...req.body, username: student.username,
    // A student logs in with their name and ID, so a password is optional.
    password: req.body.password || crypto.randomBytes(24).toString('base64url'),
  });
  if (login.error) return res.status(login.status).json({ error: login.error });
  const own = await ownSubjects(req, req.body.subjects);
  if (own.error) return res.status(403).json({ error: own.error });
  const choices = await checkStudentChoices(req.body.grade, own.ids.map((id) => ({ subject_id: id, teacher_id: req.userId })));
  if (choices.error) return res.status(400).json({ error: choices.error });
  const cls = await checkClass(req.body.class_name, choices.grade);
  if (cls.error) return res.status(400).json({ error: cls.error });

  const hash = await bcrypt.hash(login.password, 10);
  const id = await inTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO users (name, username, email, password_hash, role, status, approved_at, grade, class_name, created_by, student_id, id_login)
       VALUES ($1, $2, $3, $4, 'student', 'approved', now(), $5, $6, $7, $8, true) RETURNING id`,
      [login.name, login.username, login.email, hash, choices.grade, cls.class_name, req.userId, student.student_id],
    );
    await setStudentSubjects(client, rows[0].id, choices.pairs);
    return rows[0].id;
  });
  const [start] = await makeStartCodes([id]);
  res.status(201).json({ student: await findStudent(req, id), start_code: start?.code });
}));

// { name?, email?, student_id?, grade?, class_name?, subjects?: [subject_id, ...] }
// subjects lists which of this teacher's subjects the student takes with them; their other subjects stay.
router.patch('/students/:id', wrap(async (req, res) => {
  const student = await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  const current = await loadProfile(student.id);

  const name = req.body.name === undefined ? current.name : String(req.body.name).trim();
  const email = req.body.email === undefined ? current.email : (String(req.body.email).trim().toLowerCase() || null);
  if (!name) return res.status(400).json({ error: 'Name cannot be empty.' });
  if (email && !EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address, or leave it empty.' });
  if (email && email !== current.email) {
    const clash = await query('SELECT 1 FROM users WHERE id <> $1 AND lower(email) = $2', [student.id, email]);
    if (clash.rowCount) return res.status(409).json({ error: 'Another account already uses that email.' });
  }

  let studentId = null;
  if (req.body.student_id !== undefined) {
    const typed = await checkStudentId(req.body.student_id, student.id);
    if (typed.error) return res.status(400).json({ error: typed.error });
    studentId = typed.student_id;
  }

  let pairs = currentPairs(current);
  if (req.body.subjects !== undefined) {
    const own = await ownSubjects(req, req.body.subjects);
    if (own.error) return res.status(403).json({ error: own.error });
    const others = pairs.filter((p) => p.teacher_id !== req.userId && !own.ids.includes(p.subject_id));
    pairs = [...others, ...own.ids.map((id) => ({ subject_id: id, teacher_id: req.userId }))];
  }
  const subjectsChange = req.body.subjects !== undefined || req.body.grade !== undefined;
  let grade = current.grade;
  if (subjectsChange) {
    const choices = await checkStudentChoices(req.body.grade ?? current.grade, pairs);
    if (choices.error) return res.status(400).json({ error: choices.error });
    grade = choices.grade;
    pairs = choices.pairs;
  }
  let className = current.class_name;
  if (req.body.class_name !== undefined) {
    const cls = await checkClass(req.body.class_name, grade);
    if (cls.error) return res.status(400).json({ error: cls.error });
    className = cls.class_name;
  }

  await inTransaction(async (client) => {
    await client.query(
      'UPDATE users SET name = $2, email = $3, grade = $4, class_name = $5 WHERE id = $1',
      [student.id, name, email, grade, className],
    );
    if (subjectsChange) await setStudentSubjects(client, student.id, pairs);
    if (studentId) await setStudentId(client, student.id, studentId);
  });
  // A student taken off all of this teacher's subjects is no longer theirs to see.
  res.json({ student: await findStudent(req, student.id) });
}));

// Start codes for the students of one class who have not chosen a PIN yet: { class_name } → { students: [{ name, student_id, code }], until }.
// Shown once, to print and cut; asking again makes new ones.
router.post('/start-codes', requireConfirmed, wrap(async (req, res) => {
  const { sql, params } = scope(req);
  const { rows } = await query(
    `SELECT s.id, s.name, s.student_id FROM users s WHERE ${sql} AND lower(s.class_name) = lower($${params.length + 1})
        AND s.id_login AND s.pin_hash IS NULL AND s.status = 'approved' ORDER BY s.name`, [...params, String(req.body.class_name ?? '')]);
  const codes = new Map((await makeStartCodes(rows.map((r) => r.id))).map((c) => [c.id, c]));
  for (const r of rows) await logEvent(r.id, 'start_code', req, req.userId);
  res.status(201).json({ students: rows.map((r) => ({ name: r.name, student_id: r.student_id, code: codes.get(r.id)?.code })), until: codes.values().next().value?.until ?? null });
}));

// Clears a forgotten PIN: the student is logged out and chooses a new one at the next login, with the start code in the answer.
router.delete('/students/:id/pin', requireConfirmed, wrap(async (req, res) => {
  const student = await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  if (!student.id_login) return res.status(400).json({ error: 'This student logs in with a password, not a PIN.' });
  await savePin(student.id, null);
  await logEvent(student.id, 'pin_reset', req, req.userId);
  const [start] = await makeStartCodes([student.id]);
  res.json({ ok: true, start_code: start?.code, until: start?.until });
}));

// Set a new password for a student who forgot theirs: { password }
router.post('/students/:id/password', wrap(async (req, res) => {
  const student = await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  const password = String(req.body.password || '');
  const weak = passwordProblem(password, student);
  if (weak) return res.status(400).json({ error: weak });
  await savePassword(student.id, password);
  await logEvent(student.id, 'password_reset', req, req.userId);
  res.json({ ok: true });
}));

export default router;
