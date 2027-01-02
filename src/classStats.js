import { query } from './db.js';
import { FINISHED } from './finished.js';
import { ZONE } from './learning.js';
import { PREVIEW } from './stats.js';
import { PACES, PUT_RIGHT, isQuick, median } from './nextSteps.js';

// The numbers behind the statistics of one class in one subject (routes/statistics.js). One query reads every first try, and
// everything else is counted here. The website turns the numbers into words (client/src/lib/studentPoints.js).

const KINDS = {
  'multiple-choice': 'choice', calculation: 'calculation', equation: 'calculation', expression: 'calculation',
  diagram: 'drawing', drawing: 'drawing', flowchart: 'drawing',
  code: 'code', pseudocode: 'code', sql: 'code', trace: 'code',
};
const DAY = 86400000;

const dayHere = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE });
const lastDays = (now, n) => Array.from({ length: n }, (_, i) => dayHere.format(now - (n - 1 - i) * DAY));

// Answers to one or more questions, added up: how many, full marks, marks earned, marks possible.
const empty = () => ({ answered: 0, correct: 0, earned: 0, available: 0 });
function add(sum, r) {
  sum.answered += 1;
  sum.earned += r.awarded;
  sum.available += r.marks;
  if (r.awarded >= r.marks) sum.correct += 1;
}
const into = (map, key, r) => { if (!map.has(key)) map.set(key, empty()); add(map.get(key), r); };

// First tries of these students in this subject. fixed: they lost marks, and got every mark on a later day.
// secs: the time since their answer before this one.
const firstTries = (ids, subject) => query(
  `SELECT f.user_id, f.question_id, q.paper, q.chapter, q.answer_type, f.awarded, f.marks, f.created_at, btrim(f.answer) = '' AS blank,
          f.marked_by = 'self' AS self, pace.secs,
          to_char(f.created_at AT TIME ZONE '${ZONE}', 'YYYY-MM-DD') AS day,
          f.awarded < f.marks AND ${PUT_RIGHT} AS fixed
     FROM first_attempts f LEFT JOIN (${PACES}) pace ON pace.id = f.id JOIN questions q ON q.id = f.question_id JOIN papers p ON p.number = q.paper
    WHERE f.user_id = ANY($1) AND p.subject_id = $2`,
  [ids, subject],
);

// Homework and mock exams with questions of this subject. A teacher sees the work they set, an admin all of it.
const homework = (ids, subject, staff, teacher) => query(
  `SELECT ast.student_id, count(*)::int AS set, count(*) FILTER (WHERE ${FINISHED})::int AS finished,
          count(*) FILTER (WHERE a.due_at < now() AND NOT ${FINISHED})::int AS overdue,
          count(*) FILTER (WHERE ast.submitted_at > a.due_at)::int AS late,
          coalesce(json_agg(a.title ORDER BY a.due_at) FILTER (WHERE a.due_at < now() AND NOT ${FINISHED}), '[]') AS overdue_titles
     FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
    WHERE ast.student_id = ANY($1) AND ($3::boolean OR a.teacher_id = $4) AND EXISTS (
      SELECT 1 FROM assignment_questions aq JOIN questions q ON q.id = aq.question_id JOIN papers p ON p.number = q.paper
       WHERE aq.assignment_id = a.id AND p.subject_id = $2)
    GROUP BY ast.student_id`,
  [ids, subject, staff, teacher],
);

// students: [{ id, … }]. Gives each of them their numbers, and the numbers of the whole class.
export async function classStats(students, subject, { staff, teacher }) {
  const ids = students.map((s) => s.id);
  const [{ rows: tries }, { rows: work }, { rows: seen }, { rows: topics }] = await Promise.all([
    firstTries(ids, subject), homework(ids, subject, staff, teacher),
    query('SELECT id, last_seen_at FROM users WHERE id = ANY($1)', [ids]),
    query(`SELECT c.paper, c.number AS chapter, c.name, p.label AS paper_label, b.pages AS book FROM chapters c JOIN papers p ON p.number = c.paper
             LEFT JOIN topic_books b ON b.subject_id = p.subject_id AND b.chapter = c.number
            WHERE p.subject_id = $1 AND NOT p.hidden ORDER BY c.paper, c.number`, [subject]),
  ]);
  const now = Date.now();
  const all = { topics: new Map(), kinds: new Map(), days: new Map(), questions: new Map() };
  const mine = new Map(ids.map((id) => [id, {
    topics: new Map(), kinds: new Map(), days: new Set(), week: empty(), before: empty(), blank: 0, lost: 0, fixed: 0, self: 0, last_answer_at: null,
    secs: [], quick: empty(), steady: empty(),
  }]));
  for (const r of tries) {
    const s = mine.get(r.user_id);
    if (!s.last_answer_at || r.created_at > s.last_answer_at) s.last_answer_at = r.created_at;
    if (r.self) { s.self += 1; continue; } // a mark they gave themselves says nothing about what they know
    const topic = `${r.paper}-${r.chapter}`;
    const kind = KINDS[r.answer_type] || 'written';
    const age = (now - r.created_at.getTime()) / DAY;
    for (const x of [s, all]) { into(x.topics, topic, r); into(x.kinds, kind, r); }
    into(all.days, r.day, r);
    if (age < 14) s.days.add(r.day);
    if (age < 7) add(s.week, r); else if (age < 28) add(s.before, r);
    if (r.blank) s.blank += 1;
    if (r.awarded < r.marks) { s.lost += 1; if (r.fixed) s.fixed += 1; }
    if (r.secs !== null) { s.secs.push(r.secs); add(isQuick(r.answer_type, r.secs) ? s.quick : s.steady, r); }
    if (!all.questions.has(r.question_id)) all.questions.set(r.question_id, { ...empty(), wrong: [] });
    const q = all.questions.get(r.question_id);
    add(q, r);
    if (r.awarded < r.marks) q.wrong.push(r.user_id);
  }

  // The questions that most students lost marks on. One student alone is not a problem of the class.
  const hard = [...all.questions].filter(([, q]) => q.wrong.length >= 2)
    .sort(([, a], [, b]) => b.wrong.length - a.wrong.length || a.earned / a.available - b.earned / b.available).slice(0, 10);
  const { rows: texts } = hard.length ? await query(
    `SELECT q.id, q.label, q.subtopic, q.marks, p.label AS paper_label, e.label AS exam_label, ${PREVIEW} AS preview
       FROM questions q JOIN papers p ON p.number = q.paper LEFT JOIN exam_papers e ON e.code = q.exam_code WHERE q.id = ANY($1)`, [hard.map(([id]) => id)]) : { rows: [] };
  const none = { set: 0, finished: 0, overdue: 0, late: 0, overdue_titles: [] };
  return {
    // Only topics that somebody has answered, in the order of the syllabus.
    topics: topics.filter((t) => all.topics.has(`${t.paper}-${t.chapter}`)).map((t) => ({ key: `${t.paper}-${t.chapter}`, ...t, ...all.topics.get(`${t.paper}-${t.chapter}`) })),
    kinds: Object.fromEntries(all.kinds),
    // The last 14 days of the school, also those without an answer.
    days: lastDays(now, 14).map((day) => ({ day, ...(all.days.get(day) || empty()) })),
    hard: hard.map(([id, { answered, earned, available, wrong }]) => ({ ...texts.find((t) => t.id === id), answered, earned, available, wrong })),
    students: students.map((s) => {
      const { days, topics: t, kinds, secs, ...numbers } = mine.get(s.id);
      const { student_id, ...hw } = work.find((w) => w.student_id === s.id) || none;
      return { ...s, ...numbers, typical_secs: median(secs), active_days: days.size, topics: Object.fromEntries(t), kinds: Object.fromEntries(kinds), homework: hw, last_seen_at: seen.find((u) => u.id === s.id)?.last_seen_at || null };
    }),
  };
}

// The questions one student still has wrong in a subject (not put right on a later day), newest first.
export async function stillWrong(studentId, subject, limit = 20) {
  const { rows } = await query(
    `SELECT f.question_id AS id, f.awarded, f.marks, f.answer, f.ai_feedback, f.created_at, q.label, q.subtopic, q.answer_type, p.label AS paper_label, e.label AS exam_label, ${PREVIEW} AS preview
       FROM first_attempts f JOIN questions q ON q.id = f.question_id JOIN papers p ON p.number = q.paper LEFT JOIN exam_papers e ON e.code = q.exam_code
      WHERE f.user_id = $1 AND p.subject_id = $2 AND f.awarded < f.marks
        AND NOT ${PUT_RIGHT}
      ORDER BY f.created_at DESC, f.id DESC LIMIT $3`,
    [studentId, subject, limit],
  );
  return rows;
}
