import { Router } from 'express';
import { query } from '../db.js';
import { isStaff, requireApproved, requireAuth, requireStudent, requireTeacher, wrap } from '../auth.js';
import { MINUTES, findTest, forgetTests, giveTime, join, save, tellTest, testOfClass, watchTest } from '../classTest.js';
import { classesOf } from './quiz.js';

// The official test of a class. Teachers: /api/teacher/tests. Students: /api/tests.
const idOf = (v) => (/^\d{1,9}$/.test(v) ? Number(v) : 0);

export const teacherTests = Router();
teacherTests.use(requireAuth, requireApproved, requireTeacher);

teacherTests.get('/', wrap(async (req, res) => {
  const [quizzes, tests, classes] = await Promise.all([
    query('SELECT id, title, jsonb_array_length(questions) AS questions FROM quizzes WHERE teacher_id = $1 ORDER BY updated_at DESC', [req.userId]),
    query(`SELECT t.id, t.title, t.class_name, t.minutes, t.state, t.created_at, t.starts_at, t.shared_at IS NOT NULL AS shared, (SELECT count(*)::int FROM class_test_papers WHERE test_id = t.id) AS students
             FROM class_tests t WHERE t.teacher_id = $1 AND (t.state <> 'waiting' OR t.created_at > now() - interval '3 hours') ORDER BY t.id DESC LIMIT 60`, [req.userId]),
    classesOf(req),
  ]);
  res.json({ quizzes: quizzes.rows, tests: tests.rows, classes, minutes: MINUTES });
}));

// { quiz, class_name, minutes }: the class sees it at once, and the clock waits for /start. The questions are copied, so
// changing the quiz afterwards changes nothing here.
teacherTests.post('/', wrap(async (req, res) => {
  const { rows: [quiz] } = await query('SELECT id, title, questions FROM quizzes WHERE id = $1 AND teacher_id = $2', [Number.isInteger(req.body.quiz) ? req.body.quiz : 0, req.userId]);
  if (!quiz) return res.status(404).json({ error: 'Choose one of your quizzes.' });
  if (!quiz.questions.length) return res.status(400).json({ error: 'This quiz has no questions yet.' });
  if (!MINUTES.includes(req.body.minutes)) return res.status(400).json({ error: 'Choose how many minutes the test takes.' });
  const cls = (await classesOf(req)).find((c) => c.name === req.body.class_name);
  if (!cls) return res.status(400).json({ error: 'Choose one of your classes.' });
  forgetTests();
  const other = await testOfClass(cls.name);
  if (other) return res.status(409).json({ error: `Class ${cls.name} has a test of ${other.teacher_id === req.userId ? 'yours' : other.teacher} open: “${other.title}”. End it first.` });
  const { rows: [t] } = await query('INSERT INTO class_tests (quiz_id, teacher_id, class_name, title, questions, minutes) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [quiz.id, req.userId, cls.name, quiz.title, JSON.stringify(quiz.questions), req.body.minutes]);
  forgetTests();
  return res.status(201).json({ id: t.id });
}));

const mine = wrap(async (req, res, next) => {
  req.test = await findTest(idOf(req.params.id));
  if (!req.test || (req.test.teacher_id !== req.userId && !isStaff(req.role))) return res.status(404).json({ error: 'Test not found.' });
  return next();
});
const now = async (req, res) => { forgetTests(); tellTest(req.test.id); res.json(await watchTest(req, req.test.id, 'host', true)); };
const only = (state, error) => (req, res, next) => (req.test.state === state ? next() : res.status(409).json({ error }));

teacherTests.get('/:id', mine, wrap(async (req, res) => res.json(await watchTest(req, req.test.id, 'host'))));

// Everybody begins at the same moment.
teacherTests.post('/:id/start', mine, only('waiting', 'This test has started already.'), wrap(async (req, res) => {
  await query("UPDATE class_tests SET state = 'running', starts_at = now(), ends_at = now() + make_interval(mins => minutes) WHERE id = $1 AND state = 'waiting'", [req.test.id]);
  await now(req, res);
}));

// { minutes, student? }: more time for everybody, or for one student (also after the end).
teacherTests.post('/:id/time', mine, wrap(async (req, res) => {
  const { minutes, student } = req.body;
  const t = req.test;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 90) return res.status(400).json({ error: 'Give 1 to 90 minutes.' });
  if (t.state === 'waiting') return res.status(409).json({ error: 'The test has not started yet.' });
  if (t.shared_at) return res.status(409).json({ error: 'The results are shared, so the right answers are known. Give a new test.' });
  if (student === undefined) {
    const { rowCount } = await query("UPDATE class_tests SET ends_at = ends_at + make_interval(mins => $2) WHERE id = $1 AND state = 'running' AND ends_at > now()", [t.id, minutes]);
    if (!rowCount) return res.status(409).json({ error: 'The time is over. Give more time to single students.' });
  } else if (!Number.isInteger(student) || !(await giveTime(t, student, minutes))) return res.status(404).json({ error: 'This student is not in the class.' });
  return now(req, res);
}));

// What is written so far is handed in.
teacherTests.post('/:id/end', mine, only('running', 'This test is not running.'), wrap(async (req, res) => {
  await query('UPDATE class_test_papers SET submitted_at = now() WHERE test_id = $1 AND submitted_at IS NULL', [req.test.id]);
  await query("UPDATE class_tests SET state = 'over', ends_at = least(ends_at, now()) WHERE id = $1", [req.test.id]);
  await now(req, res);
}));

// A question with a mistake in it: { question, cancelled }. It counts for nobody then.
teacherTests.post('/:id/cancel', mine, only('over', 'Wait until the test is over.'), wrap(async (req, res) => {
  const { question: q, cancelled } = req.body;
  if (!Number.isInteger(q) || !req.test.questions[q]) return res.status(400).json({ error: 'Question not found.' });
  const list = req.test.cancelled.filter((x) => x !== q);
  if (cancelled) list.push(q);
  if (list.length === req.test.questions.length) return res.status(400).json({ error: 'One question has to count.' });
  await query('UPDATE class_tests SET cancelled = $2 WHERE id = $1', [req.test.id, list]);
  return now(req, res);
}));

// Students see their result and the right answers from now on.
teacherTests.post('/:id/share', mine, only('over', 'Somebody is still writing.'), wrap(async (req, res) => {
  await query('UPDATE class_tests SET shared_at = coalesce(shared_at, now()) WHERE id = $1', [req.test.id]);
  await now(req, res);
}));

teacherTests.delete('/:id', mine, wrap(async (req, res) => {
  if (req.test.state === 'running') return res.status(409).json({ error: 'End the test first.' });
  await query('DELETE FROM class_tests WHERE id = $1', [req.test.id]);
  forgetTests();
  tellTest(req.test.id);
  return res.json({ ok: true });
}));

// --- Students ---
const router = Router();
router.use(requireAuth, requireApproved, requireStudent);
const className = async (req) => (await query('SELECT lower(class_name) AS name FROM users WHERE id = $1', [req.userId])).rows[0]?.name;

// A test of my class that is open, and my results.
router.get('/', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT t.id, t.title, t.starts_at, t.shared_at IS NOT NULL AS shared, t.questions, t.cancelled,
            (SELECT json_object_agg(a.question, a.choice) FROM class_test_answers a WHERE a.test_id = t.id AND a.student_id = p.student_id) AS answers
       FROM class_test_papers p JOIN class_tests t ON t.id = p.test_id WHERE p.student_id = $1 AND t.state <> 'waiting' ORDER BY t.id DESC LIMIT 100`, [req.userId]);
  const open = await testOfClass(await className(req));
  res.json({
    open: open ? { id: open.id, title: open.title, teacher: open.teacher } : null,
    tests: rows.map(({ questions, cancelled, answers, ...t }) => {
      const list = questions.map((_, i) => i).filter((i) => !cancelled.includes(i));
      return { ...t, ...(t.shared && { total: list.length, right: list.filter((i) => answers?.[i] === questions[i].right).length }) };
    }),
  });
}));

const forMe = wrap(async (req, res, next) => {
  const t = await findTest(idOf(req.params.id));
  const may = t && ((await className(req)) === t.class_name.toLowerCase() || (await query('SELECT 1 FROM class_test_papers WHERE test_id = $1 AND student_id = $2', [t.id, req.userId])).rowCount);
  if (!may) return res.status(404).json({ error: 'This test is not for your class.' });
  req.test = t;
  return next();
});
const device = (req, res, next) => (/^[\w-]{8,64}$/.test(req.body.device) ? next() : res.status(400).json({ error: 'Load the page again.' }));

router.get('/:id', forMe, wrap(async (req, res) => {
  const v = await watchTest(req, req.test.id, 'student');
  return v ? res.json(v) : res.status(404).json({ error: 'Your teacher closed this test.' });
}));
router.post('/:id/join', forMe, device, wrap(async (req, res) => {
  await join(req.test, req.userId, req.body.device, req.body.take === true);
  res.json(await watchTest(req, req.test.id, 'student', true));
}));
// { device, answers: { place: choice } }. A choice can be changed until the test is handed in.
router.post('/:id/answers', forMe, device, wrap(async (req, res) => {
  const { answers } = req.body;
  if (!answers || typeof answers !== 'object' || Object.keys(answers).length > 50) return res.status(400).json({ error: 'Choose one of the answers.' });
  const error = await save(req.test, req.userId, req.body.device, answers);
  return error ? res.status(409).json({ error }) : res.json({ ok: true });
}));
router.post('/:id/submit', forMe, device, wrap(async (req, res) => {
  const { rowCount } = await query("UPDATE class_test_papers p SET submitted_at = now() FROM class_tests t WHERE t.id = p.test_id AND t.state = 'running' AND p.test_id = $1 AND p.student_id = $2 AND p.device = $3 AND p.submitted_at IS NULL", [req.test.id, req.userId, req.body.device]);
  if (rowCount) tellTest(req.test.id);
  return res.json(await watchTest(req, req.test.id, 'student', true));
}));

export default router;
