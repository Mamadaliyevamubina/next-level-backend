import { query } from './db.js';
import { MarkingError, byRules, isDrawing, isLetterQuestion, markAnswer, underLimit } from './ai.js';

// Marking and saving one answer, for free practice (routes/practice.js) and assignments (routes/assignments.js).
// Both send the reply themselves. assignmentId is null for free practice.

const answerText = (body) => String(body.answer || '').slice(0, 20000);

// The student marked the answer themselves: { answer, ticked, awarded }. The mark can never be above the maximum.
export async function saveSelfMarked(req, res, question, assignmentId = null) {
  const points = question.criteria.length;
  const ticked = [...new Set((Array.isArray(req.body.ticked) ? req.body.ticked : [])
    .map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < points))].sort((a, b) => a - b);
  const requested = Number.isInteger(req.body.awarded) ? req.body.awarded : ticked.length;
  const awarded = Math.max(0, Math.min(question.marks, requested));
  const saved = await query(
    `INSERT INTO attempts (user_id, question_id, answer, ticked, awarded, marks, assignment_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, answer, ticked, awarded, marks, marked_by, created_at`,
    [req.userId, question.id, answerText(req.body), ticked, awarded, question.marks, assignmentId],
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
  const answer = answerText(req.body);
  if (!answer.trim()) return res.status(400).json({ error: 'Write your answer first.' });
  if (isDrawing(question)) return res.status(400).json({ error: 'Draw this answer on paper, then mark it with the mark scheme.' });
  // A–D questions and most right calculations are marked without the AI, so they do not use up the student's checks.
  if (!isLetterQuestion(question) && !byRules(question, answer) && !underLimit(req.userId)) return res.status(429).json({ error: 'You have checked a lot of answers today. Wait a while and try again.' });
  let result;
  try {
    result = await markAnswer(question, answer);
  } catch (err) {
    if (err instanceof MarkingError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  const { rows: [attempt] } = await query(
    `INSERT INTO attempts (user_id, question_id, answer, ticked, awarded, marks, assignment_id, marked_by, ai_feedback, ai_hint)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, answer, ticked, awarded, marks, marked_by, ai_hint, created_at`,
    [req.userId, question.id, answer, result.ticked, result.mark, question.marks, assignmentId, result.marked_by, result.feedback, result.hint],
  );
  const { rows: tries } = await query(
    `SELECT id, awarded, marks FROM attempts
      WHERE user_id = $1 AND question_id = $2 AND ($3::int IS NULL OR assignment_id = $3) ORDER BY created_at, id`,
    [req.userId, question.id, assignmentId],
  );
  if (req.role === 'student' && await answerLocked(req.userId, question.id)) Object.assign(attempt, { ticked: [], ai_hint: null });
  return res.status(201).json({
    correct: result.correct, attempt, try_no: tries.findIndex((t) => t.id === attempt.id) + 1, first: tries[0],
  });
}
