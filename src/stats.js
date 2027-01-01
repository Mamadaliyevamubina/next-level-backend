import { query } from './db.js';

// Progress figures for one student, shared by the student dashboard and the teacher pages.

// `papers` limits the question count to the student's course.
export async function totals(userId, papers) {
  const { rows } = await query(
    `SELECT count(*)::int AS answered,
            coalesce(sum(awarded), 0)::int AS earned,
            coalesce(sum(marks), 0)::int AS available,
            count(*) FILTER (WHERE awarded >= marks)::int AS full_marks,
            (SELECT count(*)::int FROM attempts WHERE user_id = $1) AS attempts,
            (SELECT count(*)::int FROM attempts WHERE user_id = $1 AND created_at >= date_trunc('day', now())) AS today,
            (SELECT count(*)::int FROM questions WHERE paper = ANY($2)) AS questions
       FROM first_attempts WHERE user_id = $1`,
    [userId, papers],
  );
  return rows[0];
}

export async function byPaper(userId, papers) {
  const { rows } = await query(
    `SELECT p.number AS paper, p.label, p.title, count(la.id)::int AS answered, count(q.id)::int AS questions,
            coalesce(sum(la.awarded), 0)::int AS earned, coalesce(sum(la.marks), 0)::int AS available
       FROM papers p
       JOIN questions q ON q.paper = p.number
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $1
      WHERE p.number = ANY($2)
      GROUP BY p.number, p.label, p.title ORDER BY p.number`,
    [userId, papers],
  );
  return rows;
}

export async function byChapter(userId, papers) {
  const { rows } = await query(
    `SELECT c.paper, p.label AS paper_label, c.number, c.name, count(la.id)::int AS answered, count(q.id)::int AS questions,
            coalesce(sum(la.awarded), 0)::int AS earned, coalesce(sum(la.marks), 0)::int AS available
       FROM chapters c
       JOIN papers p ON p.number = c.paper
       JOIN questions q ON q.paper = c.paper AND q.chapter = c.number
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $1
      WHERE c.paper = ANY($2)
      GROUP BY c.paper, p.label, c.number, c.name ORDER BY c.paper, c.number`,
    [userId, papers],
  );
  return rows;
}

export async function weakest(userId, limit = 6) {
  const { rows } = await query(
    `SELECT q.paper, p.label AS paper_label, q.chapter, q.subtopic,
            sum(la.awarded)::int AS earned, sum(la.marks)::int AS available, count(*)::int AS answered
       FROM first_attempts la JOIN questions q ON q.id = la.question_id JOIN papers p ON p.number = q.paper
      WHERE la.user_id = $1 AND NOT p.hidden
      GROUP BY q.paper, p.label, q.chapter, q.subtopic
     HAVING sum(la.marks) > 0 AND sum(la.awarded) < sum(la.marks)
      ORDER BY sum(la.awarded)::float / sum(la.marks), sum(la.marks) DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}

// Which try of this question it was (counted inside an assignment for assignment answers). 1 is the one that counts.
export const TRY_NO = `(SELECT count(*)::int FROM attempts f WHERE f.user_id = a.user_id AND f.question_id = a.question_id
    AND (a.assignment_id IS NULL OR f.assignment_id = a.assignment_id) AND (f.created_at, f.id) <= (a.created_at, a.id)) AS try_no`;

export async function recent(userId, limit = 8, withAnswers = false) {
  const { rows } = await query(
    `SELECT a.id, a.question_id, a.awarded, a.marks, a.created_at, q.paper, p.label AS paper_label, q.label, q.subtopic,
            e.label AS exam_label ${withAnswers ? `, a.answer, a.marked_by, a.ai_feedback, a.ai_hint, ${TRY_NO}` : ''}
       FROM attempts a
       JOIN questions q ON q.id = a.question_id
       JOIN papers p ON p.number = q.paper
       LEFT JOIN exam_papers e ON e.code = q.exam_code
      WHERE a.user_id = $1 AND a.marked_by <> 'waiting'
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $2`,
    [userId, limit],
  );
  return rows;
}

// Questions answered per day since the school started using the site (oldest first), for the activity squares.
// At most the last 53 weeks, so the chart always fits.
const FIRST_DAY = '2026-12-27';
export async function activity(userId) {
  const { rows } = await query(
    `SELECT to_char(d, 'YYYY-MM-DD') AS day, count(DISTINCT a.question_id)::int AS attempts
       FROM generate_series(greatest($2::date::timestamptz, date_trunc('day', now()) - interval '370 days'), date_trunc('day', now()), interval '1 day') d
       LEFT JOIN attempts a ON a.user_id = $1 AND a.created_at >= d AND a.created_at < d + interval '1 day'
      GROUP BY d ORDER BY d`,
    [userId, FIRST_DAY],
  );
  return rows;
}

// Every assignment of a student, newest first, with how they did. Homework counts the first try; a mock exam counts the
// teacher's mark, or the AI's suggestion until the teacher has marked it (`unmarked` = answers with no mark at all yet).
// With teacherId, only the assignments that teacher set.
export async function assignments(studentId, teacherId = null) {
  const { rows } = await query(
    `SELECT a.id, a.title, a.kind, a.due_at, a.results_released_at, ast.assigned_at, ast.submitted_at, ast.disqualified_at, r.*
       FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS questions, coalesce(sum(q.marks), 0)::int AS marks,
               count(*) FILTER (WHERE x.answered)::int AS answered,
               coalesce(sum(x.awarded), 0)::int AS earned,
               count(*) FILTER (WHERE x.awarded >= q.marks)::int AS correct,
               count(*) FILTER (WHERE x.answered AND x.awarded IS NULL)::int AS unmarked
          FROM assignment_questions aq JOIN questions q ON q.id = aq.question_id
          LEFT JOIN LATERAL (
            SELECT coalesce(m.mark, m.ai_mark) AS awarded, btrim(m.answer) <> '' AS answered FROM mock_answers m
             WHERE a.kind = 'mock' AND m.assignment_id = a.id AND m.student_id = ast.student_id AND m.question_id = q.id
            UNION ALL
            SELECT CASE WHEN l.marked_by <> 'waiting' THEN l.awarded END, true FROM first_assignment_attempts l
             WHERE a.kind <> 'mock' AND l.assignment_id = a.id AND l.user_id = ast.student_id AND l.question_id = q.id
          ) x ON true
         WHERE aq.assignment_id = a.id
      ) r
      WHERE ast.student_id = $1 AND ($2::int IS NULL OR a.teacher_id = $2)
      ORDER BY a.created_at DESC, a.id DESC`,
    [studentId, teacherId],
  );
  return rows;
}

// Number of consecutive days, ending today or yesterday, with at least one attempt.
export async function streak(userId) {
  // Days come back as 'YYYY-MM-DD' text in the database's time zone, so no time zone shifting happens in JS.
  const { rows } = await query(
    `SELECT DISTINCT to_char(created_at, 'YYYY-MM-DD') AS day, to_char(now(), 'YYYY-MM-DD') AS today
       FROM attempts WHERE user_id = $1 ORDER BY day DESC LIMIT 400`,
    [userId],
  );
  if (!rows.length) return 0;
  const key = (d) => d.toISOString().slice(0, 10);
  const have = new Set(rows.map((r) => r.day));
  const day = new Date(`${rows[0].today}T00:00:00Z`);
  if (!have.has(key(day))) day.setUTCDate(day.getUTCDate() - 1);
  let count = 0;
  while (have.has(key(day))) {
    count += 1;
    day.setUTCDate(day.getUTCDate() - 1);
  }
  return count;
}

// Marks per week for the last `weeks` weeks (oldest first): how many answers, and the share of marks earned on first tries,
// so a student can see whether they are improving.
export async function weekly(userId, weeks = 8) {
  const { rows } = await query(
    `SELECT to_char(w, 'YYYY-MM-DD') AS week, count(a.id)::int AS attempts,
            coalesce(sum(f.awarded), 0)::int AS earned, coalesce(sum(f.marks), 0)::int AS available
       FROM generate_series(date_trunc('week', now()) - ($2::int - 1) * interval '1 week', date_trunc('week', now()), interval '1 week') w
       LEFT JOIN attempts a ON a.user_id = $1 AND date_trunc('week', a.created_at) = w
       LEFT JOIN first_attempts f ON f.id = a.id
      GROUP BY w ORDER BY w`,
    [userId, weeks],
  );
  return rows;
}

// Mock exams whose results the teacher has released, newest first.
export async function mocks(userId) {
  const { rows } = await query(
    `SELECT a.id, a.title, a.results_released_at, ast.submitted_at,
            coalesce(sum(m.mark), 0)::int AS earned, sum(q.marks)::int AS marks
       FROM assignment_students ast
       JOIN assignments a ON a.id = ast.assignment_id AND a.kind = 'mock' AND a.results_released_at IS NOT NULL
       JOIN assignment_questions aq ON aq.assignment_id = a.id
       JOIN questions q ON q.id = aq.question_id
       LEFT JOIN mock_answers m ON m.assignment_id = a.id AND m.student_id = ast.student_id AND m.question_id = q.id
      WHERE ast.student_id = $1 AND ast.submitted_at IS NOT NULL
      GROUP BY a.id, ast.submitted_at
      ORDER BY a.results_released_at DESC
      LIMIT 10`,
    [userId],
  );
  return rows;
}

// The start of a question for lists. A part such as "a diatomic molecule" finishes a sentence in the introduction
// ("State which formula represents:"), so that sentence comes first.
export const PREVIEW = `left(CASE WHEN q.prompt ~ '^[a-z]' AND q.context_note ~ ':\\s*$'
  THEN regexp_replace(q.context_note, '^.*(\\n|[.?!]\\s)', '') || ' ' ELSE '' END || q.prompt, 220)`;
