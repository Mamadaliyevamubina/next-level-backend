import { query } from './db.js';
import { answerOf, attemptKey, dropPicture, hasDrawing, keepPicture, keptPicture, pictureOf } from './drawing.js';
import { MARKING_COLUMNS, MarkingError, aiEnabled, byRules, isDrawing, isLetterQuestion, markAnswer, underLimit } from './ai.js';

// Marking and saving one answer, for free practice (routes/practice.js) and assignments (routes/assignments.js).
// Both send the reply themselves. assignmentId is null for free practice.

// Only in free practice: the student marked the answer themselves, { answer, ticked, awarded }. The mark can never be above the maximum.
export async function saveSelfMarked(req, res, question) {
  const points = question.criteria.length;
  const ticked = [...new Set((Array.isArray(req.body.ticked) ? req.body.ticked : [])
    .map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < points))].sort((a, b) => a - b);
  const requested = Number.isInteger(req.body.awarded) ? req.body.awarded : ticked.length;
  const awarded = Math.max(0, Math.min(question.marks, requested));
  const saved = await query(
    `INSERT INTO attempts (user_id, question_id, answer, ticked, awarded, marks)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, answer, ticked, awarded, marks, marked_by, created_at`,
    [req.userId, question.id, answerOf(req.body), ticked, awarded, question.marks],
  );
  return res.status(201).json({ attempt: saved.rows[0] });
}

// The answer to a question, which students see only after their first try.
export const HIDDEN = { criteria: [], rejects: [], final_answer: '', answer_figures: [], max_note: '', scheme_hidden: true };

// True while the question is in an assignment or mock exam that this student still has to do: practising it must not
// show the answer first. In an assignment that ends with the first try there, in a mock exam when it is handed in.
export async function answerLocked(userId, questionId) {
  const { rowCount } = await query(
    `SELECT 1 FROM assignment_students ast
       JOIN assignment_questions aq ON aq.assignment_id = ast.assignment_id
       JOIN assignments a ON a.id = ast.assignment_id
      WHERE ast.student_id = $1 AND aq.question_id = $2 AND ast.submitted_at IS NULL
        AND (a.kind = 'mock' OR NOT EXISTS (
          SELECT 1 FROM attempts t WHERE t.assignment_id = a.id AND t.user_id = $1 AND t.question_id = $2)) LIMIT 1`,
    [userId, questionId]);
  return rowCount > 0;
}

// Marks an answer ({ answer }) and saves it → { correct, attempt, try_no, first }.
// first is the try that counts as the score; no route changes it. The site then loads the question again, now with its
// answer. The teacher's feedback is saved with the attempt.
export async function checkWithAi(req, res, question, assignmentId = null) {
  const paper = assignmentId && isDrawing(question);
  const answer = answerOf(req.body).trim() || !paper ? answerOf(req.body) : 'Drawn on paper.';
  const picture = pictureOf(req.body, answer); // of an answer drawn on the website
  // The first answer in homework is always kept, also when nobody can mark it now: it waits for the AI or the teacher.
  const keep = assignmentId && !(await query(
    'SELECT 1 FROM attempts WHERE assignment_id = $1 AND user_id = $2 AND question_id = $3 LIMIT 1', [assignmentId, req.userId, question.id])).rowCount;
  const wait = { mark: 0, ticked: [], correct: null, marked_by: 'waiting', feedback: null, hint: null };
  if (!answer.trim()) return res.status(400).json({ error: 'Write your answer first.' });
  if (paper && !keep) return res.status(409).json({ error: 'This drawing is already saved. Your teacher marks it.' });
  if (isDrawing(question) && !paper) return res.status(400).json({ error: 'Draw this answer on paper, then mark it with the mark scheme.' });
  // A–D questions and most right calculations are marked without the AI, so they do not use up the student's checks.
  if (hasDrawing(answer) && !picture && !keep) return res.status(400).json({ error: 'The drawing did not arrive. Reload the page and press Submit again.' });
  const free = paper || isLetterQuestion(question) || byRules(question, answer);
  const over = !free && !underLimit(req.userId);
  if (over && !keep) return res.status(429).json({ error: 'You have checked a lot of answers today. Wait a while and try again.' });
  let result;
  try {
    result = paper || over ? wait : await markAnswer(question, answer, picture);
  } catch (err) {
    if (err instanceof MarkingError && keep) result = wait;
    else if (err instanceof MarkingError) return res.status(err.status).json({ error: err.message });
    else throw err;
  }
  const { rows: [attempt] } = await query(
    `INSERT INTO attempts (user_id, question_id, answer, ticked, awarded, marks, assignment_id, marked_by, ai_feedback, ai_hint)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, answer, ticked, awarded, marks, marked_by, ai_hint, created_at`,
    [req.userId, question.id, answer, result.ticked, result.mark, question.marks, assignmentId, result.marked_by, result.feedback, result.hint],
  );
  const waiting = attempt.marked_by === 'waiting';
  if (waiting && picture && !paper) await keepPicture(attemptKey(attempt.id), req.userId, picture);
  if (waiting) attempt.awarded = null;
  const { rows: tries } = await query(
    `SELECT id, awarded, marks FROM attempts
      WHERE user_id = $1 AND question_id = $2 AND CASE WHEN $3::int IS NULL THEN marked_by <> 'waiting' ELSE assignment_id = $3 END ORDER BY created_at, id`,
    [req.userId, question.id, assignmentId],
  );
  if (req.role === 'student' && await answerLocked(req.userId, question.id)) Object.assign(attempt, { ticked: [], ai_hint: null });
  return res.status(201).json({
    correct: result.correct, waiting, attempt, try_no: tries.findIndex((t) => t.id === attempt.id) + 1, first: tries[0],
  });
}

// Homework answers that the AI could not mark at once: tried again every few minutes and at hand-in, one at a time. After
// five failures the answer is left to the teacher, who is told about it (routes/notifications.js).
const failures = new Map();
let running = false;
export async function markWaiting() {
  if (running) return;
  running = true;
  try {
    const { rows } = await query(
      `SELECT t.id AS attempt_id, t.answer, ${MARKING_COLUMNS}
         FROM attempts t
         JOIN questions q ON q.id = t.question_id
         JOIN papers p ON p.number = q.paper
         LEFT JOIN subjects sub ON sub.id = p.subject_id
         LEFT JOIN exam_papers e ON e.code = q.exam_code
        WHERE t.marked_by = 'waiting' AND q.answer_type <> 'drawing' AND t.id <> ALL($1)
        ORDER BY t.created_at LIMIT 200`,
      [[...failures].filter(([, n]) => n >= 5).map(([id]) => id)],
    );
    for (const row of rows) {
      if (!aiEnabled()) break;
      try {
        const r = await markAnswer(row, row.answer, hasDrawing(row.answer) ? await keptPicture(attemptKey(row.attempt_id)) : null);
        // Only while it still waits: the teacher may have marked it in the meantime.
        await query(
          `UPDATE attempts SET awarded = $2, ticked = $3, marked_by = $4, ai_feedback = $5, ai_hint = $6 WHERE id = $1 AND marked_by = 'waiting'`,
          [row.attempt_id, r.mark, r.ticked, r.marked_by, r.feedback, r.hint],
        );
        if (hasDrawing(row.answer)) await dropPicture(attemptKey(row.attempt_id));
      } catch (err) {
        if (!(err instanceof MarkingError)) throw err;
        if (err.status === 429) break; // busy: the next round tries again
        failures.set(row.attempt_id, (failures.get(row.attempt_id) || 0) + 1);
      }
    }
  } catch (err) {
    console.error('Marking the waiting answers:', err.message);
  } finally {
    running = false;
  }
}
