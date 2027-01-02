import { query } from './db.js';
import { visiblePapers } from './scope.js';

// Duels: two students answer the same five questions that neither has seen. Each has ten minutes from their own Start, at
// any time within two days. The answers are ordinary first tries, marked in the usual way; the higher score wins.
export const DUEL_QUESTIONS = 5;
export const DUEL_MINUTES = 10;
export const DUEL_HOURS = 48;

// Five questions of a subject for these two, or fewer when there are none left. Multiple choice first: it is marked at
// once and costs nothing. Questions in homework that is still open stay out, because their answers are locked.
export async function pickQuestions(a, b, subjectId) {
  const [x, y] = await Promise.all([visiblePapers(a, 'student'), visiblePapers(b, 'student')]);
  const { rows } = await query(
    `SELECT q.id FROM questions q JOIN papers p ON p.number = q.paper
      WHERE p.subject_id = $1 AND q.paper = ANY($2) AND NOT p.hidden AND q.marks BETWEEN 1 AND 2
        AND (q.answer_type = 'multiple-choice' OR q.answer_type IN ('text', 'calculation'))
        AND NOT EXISTS (SELECT 1 FROM attempts t WHERE t.question_id = q.id AND t.user_id IN ($3, $4))
        AND NOT EXISTS (SELECT 1 FROM assignment_questions aq JOIN assignment_students ast ON ast.assignment_id = aq.assignment_id
                         WHERE aq.question_id = q.id AND ast.student_id IN ($3, $4) AND ast.submitted_at IS NULL)
      ORDER BY (q.answer_type = 'multiple-choice') DESC, random() LIMIT ${DUEL_QUESTIONS}`,
    [subjectId, x.filter((n) => y.includes(n)), a, b]);
  return rows.map((r) => r.id);
}

// How far one side is. An answer counts when it is the student's first and was sent before their ten minutes were over.
const SIDE = (who) => `(SELECT json_build_object(
    'answered', count(*)::int, 'waiting', count(*) FILTER (WHERE t.marked_by = 'waiting')::int,
    'score', coalesce(sum(t.awarded) FILTER (WHERE t.marked_by NOT IN ('waiting', 'self')), 0)::int)
  FROM (SELECT DISTINCT ON (question_id) marked_by, awarded FROM attempts
         WHERE user_id = d.${who}_id AND question_id = ANY(d.questions) AND created_at <= d.${who}_started + interval '${DUEL_MINUTES} minutes'
         ORDER BY question_id, created_at, id) t) AS ${who}`;

// The duels of the last weeks with at least one student of this teacher in them, for the teacher's own page. `who` is the
// teacher's students as SQL (scope in routes/teacher.js). Students get nothing from here.
export const WATCH_DAYS = 30;
export async function watchedDuels({ sql, params }) {
  await settleDuels();
  const person = (who) => `json_build_object('id', ${who}.id, 'name', ${who}.name, 'class_name', ${who}.class_name, 'started', d.${who}_started IS NOT NULL,
    'time_up', coalesce(d.${who}_started + interval '${DUEL_MINUTES} minutes' < now(), false)) AS ${who}_who`;
  const { rows } = await query(
    `SELECT d.id, sub.id AS subject_id, sub.name AS subject, d.created_at, d.created_at + interval '${DUEL_HOURS} hours' AS until, d.settled_at, d.result,
            cardinality(d.questions) AS size, (SELECT sum(q.marks)::int FROM questions q WHERE q.id = ANY(d.questions)) AS marks,
            ${person('challenger')}, ${person('opponent')}, ${SIDE('challenger')}, ${SIDE('opponent')}
       FROM duels d JOIN subjects sub ON sub.id = d.subject_id JOIN users challenger ON challenger.id = d.challenger_id JOIN users opponent ON opponent.id = d.opponent_id
      WHERE d.created_at > now() - interval '${WATCH_DAYS} days' AND EXISTS (SELECT 1 FROM users s WHERE s.id IN (d.challenger_id, d.opponent_id) AND ${sql})
      ORDER BY d.created_at DESC, d.id DESC LIMIT 500`, params);
  return rows.map(({ challenger, opponent, challenger_who: c, opponent_who: o, ...d }) => {
    const side = (who, n) => ({ ...who, answered: n.answered, score: who.started ? n.score : null, done: who.started && (who.time_up || n.answered >= d.size) });
    return { ...d, state: d.result ? 'over' : o.started ? 'playing' : 'asked', challenger: side(c, challenger), opponent: side(o, opponent) };
  });
}

// Duels that are over get their result. Runs before anything about the competition is read.
export async function settleDuels() {
  const { rows } = await query(
    `SELECT d.id, cardinality(d.questions) AS size, ${SIDE('challenger')}, ${SIDE('opponent')},
            d.challenger_started IS NOT NULL AS c_on, d.opponent_started IS NOT NULL AS o_on,
            d.challenger_started + interval '${DUEL_MINUTES} minutes' < now() AS c_time, d.opponent_started + interval '${DUEL_MINUTES} minutes' < now() AS o_time,
            d.created_at + interval '${DUEL_HOURS} hours' < now() AS closed,
            greatest(d.challenger_started, d.opponent_started) < now() - interval '1 hour' AS late
       FROM duels d WHERE d.settled_at IS NULL`);
  for (const d of rows) {
    const over = (side, on, time) => on && (side.answered >= d.size || time);
    const c = over(d.challenger, d.c_on, d.c_time);
    const o = over(d.opponent, d.o_on, d.o_time);
    let result = null;
    if (c && o) {
      if ((d.challenger.waiting || d.opponent.waiting) && !d.late) continue; // the AI is still marking
      result = d.challenger.score === d.opponent.score ? 'draw' : d.challenger.score > d.opponent.score ? 'challenger' : 'opponent';
    } else if (d.closed && !d.o_on) result = 'void'; // never accepted: nobody wins or loses
    else if (d.closed && !d.c_on && o) result = 'opponent'; // the one who asked for the duel did not play
    if (!result) continue;
    await query('UPDATE duels SET settled_at = now(), result = $2, challenger_score = $3, opponent_score = $4 WHERE id = $1 AND settled_at IS NULL',
      [d.id, result, d.challenger.score, d.opponent.score]);
  }
}
