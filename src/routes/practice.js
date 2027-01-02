import { Router } from 'express';
import { query } from '../db.js';
import { isStaff, requireApproved, requireAuth, wrap } from '../auth.js';
import * as stats from '../stats.js';
import { PREVIEW } from '../stats.js';
import { practicePapers } from '../scope.js';
import { examinerReport } from '../examiner.js';
import { MarkingError, MARKING_COLUMNS, aiEnabled, hideKey, isDrawing, isLetterQuestion } from '../ai.js';
import { HIDDEN, answerLocked, checkWithAi, saveSelfMarked } from '../attempts.js';
import { homeworkFirst, homeworkFirstQuestion } from '../homeworkFirst.js';
import { askWhy } from '../askWhy.js';
import { explain } from '../explain.js';
import { PUT_RIGHT, nextSteps } from '../nextSteps.js';

const router = Router();
router.use(requireAuth, requireApproved);

// Papers this account may use, worked out once per request.
router.use(wrap(async (req, res, next) => {
  req.papers = await practicePapers(req.userId, req.role);
  next();
}));

const ORDER = 'q.chapter, q.subtopic, q.exam_code, q.id';

// While the AI marks, students do not mark themselves: they would see the mark scheme before their first try.
const aiMarksFor = (req) => req.role === 'student' && aiEnabled();
// Teachers see the answers at once, except when they practise in their own study group (?group=1).
const asLearner = (req) => req.role === 'student' || req.query.group === '1';

const paperNumber = (req, value) => {
  const n = Number(value);
  return req.papers.includes(n) ? n : null;
};

// Papers with their chapters and how far this student has got in each.
router.get('/papers', wrap(async (req, res) => {
  const papers = await query(
    `SELECT p.*, s.code AS subject_code, s.name AS subject_name
       FROM papers p LEFT JOIN subjects s ON s.id = p.subject_id
      WHERE p.number = ANY($1) ORDER BY p.number`,
    [req.papers],
  );
  const chapters = await query(
    `SELECT c.paper, c.number, c.name,
            count(q.id)::int AS questions,
            count(la.id)::int AS attempted,
            coalesce(sum(la.awarded), 0)::int AS earned,
            coalesce(sum(la.marks), 0)::int AS available
       FROM chapters c
       LEFT JOIN questions q ON q.paper = c.paper AND q.chapter = c.number
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $1
      GROUP BY c.paper, c.number, c.name
      ORDER BY c.paper, c.number`,
    [req.userId],
  );
  const exams = await query('SELECT code, paper, label FROM exam_papers ORDER BY paper, code');
  res.json({
    papers: papers.rows.map((p) => {
      const chs = chapters.rows.filter((c) => c.paper === p.number);
      const sum = (k) => chs.reduce((t, c) => t + c[k], 0);
      return {
        ...p,
        questions: sum('questions'),
        attempted: sum('attempted'),
        earned: sum('earned'),
        available: sum('available'),
        chapters: chs,
        exams: exams.rows.filter((e) => e.paper === p.number),
      };
    }),
  });
}));

// Question list for one paper, with filters.
router.get('/papers/:paper/questions', wrap(homeworkFirst), wrap(async (req, res) => {
  const paper = paperNumber(req, req.params.paper);
  if (!paper) return res.status(404).json({ error: 'No such paper.' });

  const params = [req.userId, paper];
  const where = ['q.paper = $2'];
  const add = (sql, value) => { params.push(value); where.push(sql.replaceAll('?', `$${params.length}`)); };

  if (req.query.chapter) {
    if (!Number.isInteger(Number(req.query.chapter))) return res.status(400).json({ error: 'That chapter is not valid.' });
    add('q.chapter = ?', Number(req.query.chapter));
  }
  if (req.query.exam) add('q.exam_code = ?', String(req.query.exam));
  if (req.query.type) add('q.answer_type = ?', String(req.query.type));
  if (req.query.search) {
    add('(q.prompt ILIKE ? OR q.subtopic ILIKE ?)', `%${String(req.query.search).trim()}%`);
  }
  if (req.query.status === 'new') where.push('la.id IS NULL');
  if (req.query.status === 'review') where.push('la.awarded < la.marks');
  if (req.query.status === 'mistakes') where.push(`EXISTS (SELECT 1 FROM first_attempts f WHERE f.user_id = $1 AND f.question_id = q.id AND f.marked_by <> 'self' AND f.awarded < f.marks AND NOT ${PUT_RIGHT})`);
  if (req.query.status === 'done') where.push('la.awarded >= la.marks');
  if (req.query.bookmarked === '1') where.push('b.user_id IS NOT NULL');

  const { rows } = await query(
    `SELECT q.id, q.label, q.marks, q.chapter, q.subtopic, q.answer_type, q.exam_code,
            e.label AS exam_label, ${PREVIEW} AS preview,
            la.awarded, (b.user_id IS NOT NULL) AS bookmarked
       FROM questions q
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $1
       LEFT JOIN bookmarks b ON b.question_id = q.id AND b.user_id = $1
      WHERE ${where.join(' AND ')}
      ORDER BY ${ORDER}`,
    params,
  );
  res.json({ questions: rows });
}));

// Picks a question to practise next: unanswered first, then ones that lost marks.
router.get('/papers/:paper/next', wrap(homeworkFirst), wrap(async (req, res) => {
  const paper = paperNumber(req, req.params.paper);
  if (!paper) return res.status(404).json({ error: 'No such paper.' });
  const params = [req.userId, paper];
  let chapterFilter = '';
  if (req.query.chapter) {
    if (!Number.isInteger(Number(req.query.chapter))) return res.status(400).json({ error: 'That chapter is not valid.' });
    params.push(Number(req.query.chapter));
    chapterFilter = 'AND q.chapter = $3';
  }
  const { rows } = await query(
    `SELECT q.id
       FROM questions q
       LEFT JOIN latest_attempts la ON la.question_id = q.id AND la.user_id = $1
      WHERE q.paper = $2 ${chapterFilter}
      ORDER BY CASE WHEN la.id IS NULL THEN 0 WHEN la.awarded < la.marks THEN 1 ELSE 2 END, random()
      LIMIT 1`,
    params,
  );
  res.json({ id: rows[0]?.id || null });
}));

router.get('/questions/:id', wrap(homeworkFirstQuestion), wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT q.*, e.label AS exam_label, e.qp_url, e.ms_url, c.name AS chapter_name,
            p.label AS paper_label, p.subject_id, EXISTS (SELECT 1 FROM notes n WHERE n.subject_id = p.subject_id) AS has_notes, (b.user_id IS NOT NULL) AS bookmarked
       FROM questions q
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN chapters c ON c.paper = q.paper AND c.number = q.chapter
       LEFT JOIN papers p ON p.number = q.paper
       LEFT JOIN bookmarks b ON b.question_id = q.id AND b.user_id = $2
      WHERE q.id = $1 AND q.paper = ANY($3)`,
    [req.params.id, req.userId, req.papers],
  );
  const question = rows[0];
  if (!question) return res.status(404).json({ error: 'Question not found.' });

  question.choice = isLetterQuestion(question); // the site shows A–D buttons
  hideKey(question);

  const nav = await query(
    `SELECT prev_id, next_id FROM (
       SELECT q.id, lag(q.id) OVER w AS prev_id, lead(q.id) OVER w AS next_id
         FROM questions q WHERE q.paper = $2
       WINDOW w AS (ORDER BY ${ORDER})
     ) t WHERE id = $1`,
    [question.id, question.paper],
  );
  // Every question of this chapter in order with the student's score, for the strip of numbers at the top.
  const strip = await query(
    `SELECT q.id, q.label, q.marks, e.label AS exam_label, la.awarded
       FROM questions q
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $2
      WHERE q.paper = $1 AND q.chapter = $3
      ORDER BY ${ORDER}`,
    [question.paper, req.userId, question.chapter],
  );
  const attempts = await query(
    `SELECT id, answer, ticked, awarded, marks, marked_by, ai_hint, created_at FROM attempts
      WHERE user_id = $1 AND question_id = $2 AND marked_by <> 'waiting' ORDER BY created_at DESC, id DESC`,
    [req.userId, question.id],
  );
  // Students see the answer after their first try. When they mark themselves (no AI), the site shows it as they mark.
  const examiner = await examinerReport(question.exam_code, question.label);
  const page = { question, ...nav.rows[0], strip: strip.rows, attempts: attempts.rows, examiner, ai_marking: aiEnabled(), self_marking: !question.choice && (isDrawing(question) || !(asLearner(req) && aiEnabled())) };
  const locked = req.role === 'student' && (aiEnabled() || !page.self_marking) && await answerLocked(req.userId, question.id);
  if (locked) page.self_marking = false;
  if (asLearner(req) && !page.self_marking) {
    if (locked) for (const a of attempts.rows) Object.assign(a, { ticked: [], ai_hint: null });
    if (locked || !attempts.rowCount) {
      Object.assign(question, HIDDEN, { ms_url: null, answer_locked: locked });
      page.examiner = null;
      page.examiner_later = Boolean(examiner) && !locked;
    }
  }
  res.json(page);
}));

// Save a self-marked attempt. The mark is checked against the question's maximum.
// Students cannot mark themselves while AI marking is on (they do not see the mark scheme, and a self-given
// mark would count in the competition). Answers drawn on paper are the exception: they never count there.
router.post('/questions/:id/attempts', wrap(homeworkFirstQuestion), wrap(async (req, res) => {
  const { rows } = await query('SELECT id, marks, criteria, answer_type FROM questions WHERE id = $1 AND paper = ANY($2)', [req.params.id, req.papers]);
  const question = rows[0];
  if (!question) return res.status(404).json({ error: 'Question not found.' });
  if (aiMarksFor(req)) {
    if (!isDrawing(question)) return res.status(403).json({ error: 'Use "Check my answer": the AI marks it and your teacher sees the feedback.' });
    if (await answerLocked(req.userId, question.id)) return res.status(409).json({ error: 'This question is in your homework or mock exam. Do it there first.' });
  }
  return saveSelfMarked(req, res, question);
}));

// Check an answer with the AI marker: { answer }.
// The first try is the student's score. After it they see the mark scheme and may try again (see attempts.js).
router.post('/questions/:id/check', wrap(homeworkFirstQuestion), wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT ${MARKING_COLUMNS}
       FROM questions q JOIN papers p ON p.number = q.paper
       LEFT JOIN subjects sub ON sub.id = p.subject_id
       LEFT JOIN exam_papers e ON e.code = q.exam_code
      WHERE q.id = $1 AND q.paper = ANY($2)`,
    [req.params.id, req.papers],
  );
  const question = rows[0];
  if (!question) return res.status(404).json({ error: 'Question not found.' });
  return checkWithAi(req, res, question);
}));

// A question with its answer, for explaining it. Also the teachers' own questions, for the students who have them in an
// assignment, for their teacher and for staff.
const toExplain = async (req) => (await query(
  `SELECT id, prompt, context_note, answer_type, final_answer, figures, criteria FROM questions q
    WHERE id = $1 AND (paper = ANY($2) OR (q.id LIKE 'up-%' AND ($3::boolean
      OR EXISTS (SELECT 1 FROM uploads u WHERE 'up-' || u.id = q.exam_code AND u.teacher_id = $4)
      OR EXISTS (SELECT 1 FROM assignment_questions aq JOIN assignment_students ast ON ast.assignment_id = aq.assignment_id WHERE aq.question_id = q.id AND ast.student_id = $4))))`,
  [req.params.id, req.papers, isStaff(req.role), req.userId])).rows[0];

// "Ask why" (src/askWhy.js): { text } → { reply, left }. Only after the student's own try, and never while the question is
// still to do in an assignment or a mock exam.
router.post('/questions/:id/ask', wrap(async (req, res) => {
  const q = await toExplain(req);
  if (!q) return res.status(404).json({ error: 'Question not found.' });
  if (req.role === 'student') {
    const { rowCount } = await query('SELECT 1 FROM attempts WHERE user_id = $1 AND question_id = $2 LIMIT 1', [req.userId, q.id]);
    if (!rowCount || await answerLocked(req.userId, q.id)) return res.status(403).json({ error: 'Answer the question first. Then you can ask why.' });
  }
  try {
    return res.json(await askWhy(req.userId, q, req.body.text));
  } catch (err) {
    if (err instanceof MarkingError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
}));

// Why one option of a multiple-choice question is right or wrong: ?letter=B → { why } (null when there is no explanation).
router.get('/questions/:id/explain', wrap(async (req, res) => {
  const q = await toExplain(req);
  if (!q || !isLetterQuestion(q)) return res.status(404).json({ error: 'Question not found.' });
  if (!/^[A-D]$/.test(req.query.letter)) return res.status(400).json({ error: 'Choose A, B, C or D.' });
  if (req.role === 'student' && await answerLocked(req.userId, q.id)) return res.json({ why: null });
  return res.json({ why: await explain(q, req.query.letter) });
}));

router.put('/questions/:id/bookmark', wrap(async (req, res) => {
  const found = await query('SELECT 1 FROM questions WHERE id = $1 AND paper = ANY($2)', [req.params.id, req.papers]);
  if (!found.rowCount) return res.status(404).json({ error: 'Question not found.' });
  await query(
    'INSERT INTO bookmarks (user_id, question_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [req.userId, req.params.id],
  );
  res.json({ bookmarked: true });
}));

router.delete('/questions/:id/bookmark', wrap(async (req, res) => {
  await query('DELETE FROM bookmarks WHERE user_id = $1 AND question_id = $2', [req.userId, req.params.id]);
  res.json({ bookmarked: false });
}));

router.get('/bookmarks', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT q.id, q.paper, p.label AS paper_label, q.label, q.marks, q.subtopic, e.label AS exam_label,
            ${PREVIEW} AS preview, la.awarded, b.created_at
       FROM bookmarks b
       JOIN questions q ON q.id = b.question_id
       JOIN papers p ON p.number = q.paper
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = b.user_id
      WHERE b.user_id = $1
      ORDER BY b.created_at DESC`,
    [req.userId],
  );
  res.json({ bookmarks: rows });
}));

// The topics to revise next, and how fast the questions are answered.
router.get('/next-steps', wrap(async (req, res) => res.json(await nextSteps(req.userId))));

router.get('/stats', wrap(async (req, res) => {
  const [totals, weakest, recent, streak, activity, weekly, mocks] = await Promise.all([
    stats.totals(req.userId, req.papers), stats.weakest(req.userId), stats.recent(req.userId),
    stats.streak(req.userId), stats.activity(req.userId), stats.weekly(req.userId, 8), stats.mocks(req.userId),
  ]);
  res.json({ totals, weakest, recent, streak, activity, weekly, mocks });
}));

// Clear my own attempts, for one paper or for everything. Not for students: their first tries are their scores.
router.delete('/progress', wrap(async (req, res) => {
  if (req.role === 'student') return res.status(403).json({ error: 'Your scores are kept for your teacher, so they cannot be deleted.' });
  const paper = req.query.paper ? paperNumber(req, req.query.paper) : null;
  if (req.query.paper && !paper) return res.status(400).json({ error: 'No such paper.' });
  const result = paper
    ? await query(
      'DELETE FROM attempts a USING questions q WHERE a.question_id = q.id AND a.user_id = $1 AND q.paper = $2',
      [req.userId, paper],
    )
    : await query('DELETE FROM attempts WHERE user_id = $1', [req.userId]);
  res.json({ deleted: result.rowCount });
}));

export default router;
