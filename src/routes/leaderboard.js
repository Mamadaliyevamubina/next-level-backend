import { Router } from 'express';
import { query } from '../db.js';
import { requireApproved, requireAuth, requireTeacher, wrap } from '../auth.js';
import { findStudent } from './teacher.js';
import { ZONE } from '../learning.js';

// The competition: students ranked by how many questions they have solved (full marks on at least one attempt)
// or by their accuracy (share of the marks, ?by=accuracy), this week, this month or ever, in one subject or all of them,
// and optionally inside one class.
const router = Router();
router.use(requireAuth, requireApproved);

const PERIODS = {
  week: `date_trunc('week', now() AT TIME ZONE '${ZONE}') AT TIME ZONE '${ZONE}'`, // the same Monday as the league
  month: `date_trunc('month', now() AT TIME ZONE '${ZONE}') AT TIME ZONE '${ZONE}'`,
  all: null,
};

// One lucky answer is no accuracy: this many answers in the period and subject before a student (or class) gets a place.
const MIN_ANSWERS = 10;

// The answers that count: first tries, in $1 = a subject or null for all. Needs a = first_attempts, q and p.
const counted = (period) => `NOT p.hidden AND ($1::int IS NULL OR p.subject_id = $1)
          AND a.marked_by <> 'self' -- a mark students gave themselves is no fair score
          AND NOT (a.marked_by = 'auto' AND a.assignment_id IS NULL AND EXISTS ( -- and answers a few seconds after the one before are guesses
            SELECT 1 FROM attempts b WHERE b.user_id = a.user_id AND b.id < a.id AND b.created_at <= a.created_at AND b.created_at > a.created_at - interval '5 seconds'))
          ${PERIODS[period] ? `AND a.created_at >= ${PERIODS[period]}` : ''}`;
const periodOf = (req) => (Object.hasOwn(PERIODS, req.query.period) ? req.query.period : 'week');

const share = (r) => (r.available ? r.earned / r.available : 0);
const byAccuracy = (x, y) => (y.tried >= MIN_ANSWERS) - (x.tried >= MIN_ANSWERS)
  || (x.tried >= MIN_ANSWERS ? share(y) - share(x) || y.earned - x.earned : y.tried - x.tried) || x.name.localeCompare(y.name);

// Shown as "solving now" when the student's last answer was this recent.
const ACTIVE_MINUTES = 15;

router.get('/', wrap(async (req, res) => {
  const period = periodOf(req);
  const accuracy = req.query.by === 'accuracy';
  const className = typeof req.query.class === 'string' ? req.query.class.trim().slice(0, 40) : '';

  const subjects = (await query(
    `SELECT DISTINCT s.id, s.code, s.name FROM subjects s JOIN papers p ON p.subject_id = s.id AND NOT p.hidden ORDER BY s.name`,
  )).rows;

  // Students start on their own (first) subject, so they compete with classmates doing the same papers.
  let subject = null;
  if (req.query.subject === 'all') subject = null;
  else if (req.query.subject && subjects.some((s) => String(s.id) === String(req.query.subject))) subject = Number(req.query.subject);
  else if (req.role === 'student') {
    const mine = await query('SELECT subject_id FROM student_subjects WHERE student_id = $1 ORDER BY subject_id LIMIT 1', [req.userId]);
    subject = mine.rows[0]?.subject_id ?? null;
  }

  const { rows } = await query(
    `WITH best AS (
       SELECT a.user_id, a.question_id, a.awarded, a.marks, a.created_at AS last_at
         FROM first_attempts a
         JOIN questions q ON q.id = a.question_id
         JOIN papers p ON p.number = q.paper
        WHERE ${counted(period)}
     )
     SELECT u.id, u.name, u.class_name,
            count(b.question_id)::int AS tried,
            (count(*) FILTER (WHERE b.awarded >= b.marks))::int AS solved,
            coalesce(sum(b.awarded), 0)::int AS earned,
            coalesce(sum(b.marks), 0)::int AS available,
            max(b.last_at) AS last_at,
            coalesce(max(b.last_at) > now() - make_interval(mins => $2), false) AS active
       FROM users u
       LEFT JOIN best b ON b.user_id = u.id
      WHERE u.role = 'student' AND u.status = 'approved' AND coalesce(u.grade, 9) >= 9
        AND ($1::int IS NULL
             OR EXISTS (SELECT 1 FROM student_subjects ss WHERE ss.student_id = u.id AND ss.subject_id = $1)
             OR b.question_id IS NOT NULL)
      GROUP BY u.id
      ORDER BY solved DESC, earned DESC, tried DESC, u.name`,
    [subject, ACTIVE_MINUTES],
  );
  if (accuracy) rows.sort(byAccuracy);

  // Class against class: by questions solved per student, so that a big class has no advantage.
  const byClass = new Map();
  for (const r of rows) {
    if (!r.class_name) continue;
    const c = byClass.get(r.class_name) || { name: r.class_name, students: 0, taking_part: 0, tried: 0, solved: 0, earned: 0, available: 0 };
    c.students += 1;
    c.taking_part += r.tried > 0 ? 1 : 0;
    for (const k of ['tried', 'solved', 'earned', 'available']) c[k] += r[k];
    byClass.set(r.class_name, c);
  }
  const classTable = [...byClass.values()]
    .map((c) => ({ ...c, average: Math.round((c.solved / c.students) * 10) / 10 }))
    .sort(accuracy ? byAccuracy : (x, y) => y.solved / y.students - x.solved / x.students || y.earned / y.students - x.earned / x.students || x.name.localeCompare(y.name));
  classTable.forEach((c, i) => {
    const prev = classTable[i - 1];
    if (accuracy) c.place = c.tried < MIN_ANSWERS ? null : prev && share(prev) === share(c) && prev.earned === c.earned ? prev.place : i + 1;
    else c.place = prev && prev.solved / prev.students === c.solved / c.students && prev.earned / prev.students === c.earned / c.students ? prev.place : i + 1;
  });

  // Ties share a place: 1, 2, 2, 4.
  let place = 0;
  const inView = className ? rows.filter((r) => r.class_name === className) : rows;
  const ranked = inView.map((r, i) => {
    const prev = inView[i - 1];
    if (!prev || prev.earned !== r.earned || (accuracy ? share(prev) !== share(r) : prev.solved !== r.solved)) place = i + 1;
    return { ...r, place: accuracy && r.tried < MIN_ANSWERS ? null : place, me: r.id === req.userId };
  });
  const started = ranked.filter((r) => r.tried > 0 || r.me);
  const classes = (await query(
    `SELECT DISTINCT class_name FROM users
      WHERE role = 'student' AND status = 'approved' AND coalesce(grade, 9) >= 9 AND class_name <> '' ORDER BY class_name`,
  )).rows.map((r) => r.class_name);

  res.json({
    period,
    by: accuracy ? 'accuracy' : 'solved',
    min_answers: MIN_ANSWERS,
    subject,
    class: className,
    subjects,
    classes,
    class_table: classTable,
    my_class: rows.find((r) => r.id === req.userId)?.class_name || '',
    leaders: started.slice(0, 100),
    me: ranked.find((r) => r.me) || null,
    competitors: ranked.length,
    not_started: ranked.filter((r) => r.tried === 0 && !r.me).length,
    solved_total: ranked.reduce((t, r) => t + r.solved, 0),
    active_now: ranked.filter((r) => r.active).length,
  });
}));

// For teachers: one student of the table, subject by subject. The same numbers as the table with each subject chosen, so
// every teacher may see them; `own` says whether the pages with the student's homework and topics open for this teacher.
router.get('/students/:id', requireTeacher, wrap(async (req, res) => {
  const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
  const { rows: [student] } = await query("SELECT id, name, class_name FROM users WHERE id = $1 AND role = 'student' AND status = 'approved'", [id]);
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  const period = periodOf(req);
  const { rows } = await query(
    `SELECT s.id, s.name, count(a.id)::int AS tried,
            (count(*) FILTER (WHERE a.awarded >= a.marks))::int AS solved,
            (count(*) FILTER (WHERE a.awarded > 0 AND a.awarded < a.marks))::int AS partly,
            (count(*) FILTER (WHERE a.awarded <= 0))::int AS wrong,
            coalesce(sum(a.awarded), 0)::int AS earned, coalesce(sum(a.marks), 0)::int AS available, max(a.created_at) AS last_at
       FROM first_attempts a JOIN questions q ON q.id = a.question_id JOIN papers p ON p.number = q.paper JOIN subjects s ON s.id = p.subject_id
      WHERE a.user_id = $2 AND ${counted(period)}
      GROUP BY s.id ORDER BY tried DESC, s.name`, [null, id]);
  res.json({ student, period, subjects: rows, own: Boolean(await findStudent(req, id)) });
}));

export default router;
