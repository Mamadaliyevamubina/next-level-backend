import { query } from './db.js';
import { MarkingError, isLetterQuestion, markAnswer, underLimit } from './ai.js';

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

// The AI marks the answer against the mark scheme: { answer } → { correct, attempt }.
// The teacher's feedback is saved with the attempt. The student gets the mark and a hint only, not the points
// they missed, so the answer is not given away.
export async function checkWithAi(req, res, question, assignmentId = null) {
  const answer = answerText(req.body);
  if (!answer.trim()) return res.status(400).json({ error: 'Write your answer first.' });
  // A–D questions are marked without the AI, so they do not use up the student's checks.
  if (!isLetterQuestion(question) && !underLimit(req.userId)) return res.status(429).json({ error: 'You have checked a lot of answers in a short time. Wait a few minutes and try again.' });
  let result;
  try {
    result = await markAnswer(question, answer);
  } catch (err) {
    if (err instanceof MarkingError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
  const saved = await query(
    `INSERT INTO attempts (user_id, question_id, answer, ticked, awarded, marks, assignment_id, marked_by, ai_feedback, ai_hint)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, answer, awarded, marks, marked_by, ai_hint, created_at`,
    [req.userId, question.id, answer, result.ticked, result.mark, question.marks, assignmentId, result.marked_by, result.feedback, result.hint],
  );
  return res.status(201).json({ correct: result.correct, attempt: saved.rows[0] });
}
