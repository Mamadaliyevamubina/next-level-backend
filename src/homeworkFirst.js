import { query } from './db.js';
import { DUEL_MINUTES } from './duels.js';

// Homework comes before practice: while a student has homework to hand in, they get no practice questions and start no
// duels. Revision notes and flashcards stay open, because they help with the homework. A mock exam does not count:
// students practise for it. The website works out the same from GET /api/assignments (lib/homework.js there).

const TO_DO = `FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
  WHERE ast.student_id = $1 AND ast.submitted_at IS NULL AND a.kind <> 'mock'
    AND EXISTS (SELECT 1 FROM assignment_questions aq WHERE aq.assignment_id = a.id)`;

const refuse = (res) => res.status(409).json({ code: 'homework_first', error: 'Homework first. Hand in your homework, then practice opens again.' });

export async function homeworkFirst(req, res, next) {
  if (req.role !== 'student') return next();
  const { rowCount } = await query(`SELECT 1 ${TO_DO} LIMIT 1`, [req.userId]);
  return rowCount ? refuse(res) : next();
}

// The same for one question (:id), but what a student is in the middle of can be finished: a question they had open when
// the homework arrived (two hours), and a duel they have started.
export async function homeworkFirstQuestion(req, res, next) {
  if (req.role !== 'student') return next();
  const { rowCount } = await query(
    `SELECT 1 ${TO_DO} AND ast.assigned_at < now() - interval '2 hours' AND NOT EXISTS (
       SELECT 1 FROM duels d WHERE $2 = ANY(d.questions)
          AND ((d.challenger_id = $1 AND d.challenger_started > now() - make_interval(mins => $3))
            OR (d.opponent_id = $1 AND d.opponent_started > now() - make_interval(mins => $3)))) LIMIT 1`,
    [req.userId, req.params.id, DUEL_MINUTES + 5]);
  return rowCount ? refuse(res) : next();
}
