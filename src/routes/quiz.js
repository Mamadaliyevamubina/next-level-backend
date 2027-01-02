import fs from 'node:fs';
import { Router } from 'express';
import { query } from '../db.js';
import { isStaff, requireApproved, requireAuth, requireStudent, requireTeacher, wrap } from '../auth.js';
import { READ_SECONDS, answer, findGame, forgetOpen, gameCopy, openGames, readQuiz, tell, watch } from '../quiz.js';
import { testNow } from '../classTest.js';

// The live quiz. Teachers: /api/teacher/quizzes (their quizzes, and the games they run). Students: /api/quiz.
const idOf = (v) => (/^\d{1,9}$/.test(v) ? Number(v) : 0);
const STARTERS = JSON.parse(fs.readFileSync(new URL('../../seed/starter-quizzes.json', import.meta.url), 'utf8'));

export const teacherQuizzes = Router();
teacherQuizzes.use(requireAuth, requireApproved, requireTeacher);

const findQuiz = async (req) => (await query('SELECT id, title, questions FROM quizzes WHERE id = $1 AND teacher_id = $2', [idOf(req.params.id), req.userId])).rows[0];
// The classes a teacher can play with: their own, or every class for admins.
export const classesOf = async (req) => (await query(
  `SELECT c.name, max(c.grade) AS grade, (SELECT count(*)::int FROM users u WHERE u.role = 'student' AND u.status = 'approved' AND lower(u.class_name) = lower(c.name)) AS students
     FROM classes c WHERE $1::boolean OR c.teacher_id = $2 GROUP BY c.name ORDER BY max(c.grade), c.name`, [isStaff(req.role), req.userId])).rows;

teacherQuizzes.get('/', wrap(async (req, res) => {
  const [quizzes, games, classes] = await Promise.all([
    query('SELECT id, title, jsonb_array_length(questions) AS questions, updated_at FROM quizzes WHERE teacher_id = $1 ORDER BY updated_at DESC', [req.userId]),
    query(`SELECT g.id, g.title, g.class_name, g.created_at, g.state, (SELECT count(*)::int FROM quiz_players WHERE game_id = g.id) AS players,
                  (SELECT round(100 * avg(correct::int))::int FROM quiz_answers WHERE game_id = g.id) AS percent
             FROM quiz_games g WHERE g.teacher_id = $1 AND (g.state <> 'over' OR EXISTS (SELECT 1 FROM quiz_answers WHERE game_id = g.id)) ORDER BY g.id DESC LIMIT 40`, [req.userId]),
    classesOf(req),
  ]);
  res.json({ quizzes: quizzes.rows, games: games.rows, classes, starters: STARTERS.map((s) => ({ key: s.key, grade: s.grade, title: s.title, questions: s.questions.length })) });
}));

// A new quiz: { title, questions }, or a copy of a ready one: { starter }.
teacherQuizzes.post('/', wrap(async (req, res) => {
  const starter = req.body.starter !== undefined && STARTERS.find((s) => s.key === req.body.starter);
  if (req.body.starter !== undefined && !starter) return res.status(404).json({ error: 'Quiz not found.' });
  const q = readQuiz(starter || req.body);
  if (q.error) return res.status(400).json({ error: q.error });
  const { rows: [{ n }] } = await query('SELECT count(*)::int AS n FROM quizzes WHERE teacher_id = $1', [req.userId]);
  if (n >= 300) return res.status(409).json({ error: 'You have 300 quizzes. Delete an old one first.' });
  const { rows: [row] } = await query('INSERT INTO quizzes (teacher_id, title, questions) VALUES ($1, $2, $3) RETURNING id', [req.userId, q.title, JSON.stringify(q.questions)]);
  return res.status(201).json({ id: row.id });
}));

// --- Games (before /:id, which would catch "games") ---
const requireHost = wrap(async (req, res, next) => {
  req.game = await findGame(idOf(req.params.id));
  if (!req.game || (req.game.teacher_id !== req.userId && !isStaff(req.role))) return res.status(404).json({ error: 'Game not found.' });
  return next();
});

teacherQuizzes.get('/games/:id', requireHost, wrap(async (req, res) => res.json(await watch(req, req.game.id, 'host'))));

// Opens a game: { quiz, class_name, speed, mix }. The students of the class see it at once.
teacherQuizzes.post('/games', wrap(async (req, res) => {
  const { rows: [quiz] } = await query('SELECT id, title, questions FROM quizzes WHERE id = $1 AND teacher_id = $2', [Number.isInteger(req.body.quiz) ? req.body.quiz : 0, req.userId]);
  if (!quiz) return res.status(404).json({ error: 'Quiz not found.' });
  if (!quiz.questions.length) return res.status(400).json({ error: 'This quiz has no questions yet.' });
  const cls = (await classesOf(req)).find((c) => c.name === req.body.class_name);
  if (!cls) return res.status(400).json({ error: 'Choose one of your classes.' });
  forgetOpen();
  const running = (await openGames()).find((g) => g.class_name.toLowerCase() === cls.name.toLowerCase());
  if (running) {
    const { rows } = await query("UPDATE quiz_games SET state = 'over' WHERE id = $1 AND teacher_id = $2 RETURNING id", [running.id, req.userId]);
    if (!rows.length) return res.status(409).json({ error: `Class ${cls.name} is playing a quiz of ${running.teacher} now. Wait until it is over.` });
    tell(running.id);
  }
  const { rows: [g] } = await query('INSERT INTO quiz_games (quiz_id, teacher_id, class_name, title, questions, speed) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [quiz.id, req.userId, cls.name, quiz.title, JSON.stringify(gameCopy(quiz.questions, req.body.mix === true)), req.body.speed !== false]);
  forgetOpen();
  return res.status(201).json({ id: g.id });
}));

// One step on: { key } is what the teacher's screen showed, so that two quick presses are one step.
teacherQuizzes.post('/games/:id/next', requireHost, wrap(async (req, res) => {
  const g = req.game;
  const [state, current] = String(req.body.key ?? '').split('.');
  if (state === g.state && Number(current) === g.current && state !== 'over') {
    const last = g.current + 1 >= g.questions.length;
    const to = g.state === 'lobby' ? ['question', 0] : g.state === 'question' ? ['reveal', g.current] : last ? ['over', g.current] : ['question', g.current + 1];
    const seconds = to[0] === 'question' ? g.questions[to[1]].seconds : null;
    const { rowCount } = await query(
      `UPDATE quiz_games SET state = $2, current = $3,
              opens_at = CASE WHEN $4::int IS NULL THEN opens_at ELSE now() + interval '${READ_SECONDS} seconds' END,
              closes_at = CASE WHEN $4::int IS NULL THEN closes_at ELSE now() + make_interval(secs => ${READ_SECONDS} + $4::int) END
        WHERE id = $1 AND state = $5 AND current = $6`, [g.id, to[0], to[1], seconds, g.state, g.current]);
    if (rowCount) { if (to[0] === 'over') forgetOpen(); tell(g.id); }
  }
  req.query = {};
  res.json(await watch(req, g.id, 'host'));
}));

teacherQuizzes.post('/games/:id/end', requireHost, wrap(async (req, res) => {
  // A question nobody could finish does not count.
  if (req.game.state === 'question') await query('DELETE FROM quiz_answers WHERE game_id = $1 AND question = $2', [req.game.id, req.game.current]);
  await query("UPDATE quiz_games SET current = CASE state WHEN 'question' THEN current - 1 WHEN 'lobby' THEN -1 ELSE current END, state = 'over' WHERE id = $1 AND state <> 'over'", [req.game.id]);
  forgetOpen();
  tell(req.game.id);
  req.query = {};
  res.json(await watch(req, req.game.id, 'host'));
}));

teacherQuizzes.get('/:id', wrap(async (req, res) => {
  const quiz = await findQuiz(req);
  return quiz ? res.json({ quiz }) : res.status(404).json({ error: 'Quiz not found.' });
}));

teacherQuizzes.put('/:id', wrap(async (req, res) => {
  const q = readQuiz(req.body);
  if (q.error) return res.status(400).json({ error: q.error });
  const { rowCount } = await query('UPDATE quizzes SET title = $3, questions = $4, updated_at = now() WHERE id = $1 AND teacher_id = $2', [idOf(req.params.id), req.userId, q.title, JSON.stringify(q.questions)]);
  return rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Quiz not found.' });
}));

// The results of games already played stay.
teacherQuizzes.delete('/:id', wrap(async (req, res) => {
  const { rowCount } = await query('DELETE FROM quizzes WHERE id = $1 AND teacher_id = $2', [idOf(req.params.id), req.userId]);
  return rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Quiz not found.' });
}));

// --- Students ---
const router = Router();
router.use(requireAuth, requireApproved, requireStudent);

const classOf = async (req) => (await query('SELECT lower(class_name) AS name FROM users WHERE id = $1', [req.userId])).rows[0]?.name;

// The quiz my class is playing now, and a test to write or a result to see, if there is one.
router.get('/now', wrap(async (req, res) => {
  const [games, mine] = await Promise.all([openGames(), classOf(req)]);
  const g = mine && games.find((x) => x.class_name.toLowerCase() === mine);
  res.json({ game: g ? { id: g.id, title: g.title, teacher: g.teacher } : null, test: await testNow(req.userId, mine) });
}));

// Only for the class it is played with, and for those who were in it.
const requireClass = wrap(async (req, res, next) => {
  const g = await findGame(idOf(req.params.id));
  const inIt = g && ((await classOf(req)) === g.class_name.toLowerCase() || (await query('SELECT 1 FROM quiz_players WHERE game_id = $1 AND student_id = $2', [g.id, req.userId])).rowCount);
  if (!inIt) return res.status(404).json({ error: 'This quiz is not for your class.' });
  req.game = g;
  return next();
});

router.get('/:id', requireClass, wrap(async (req, res) => res.json(await watch(req, req.game.id, 'student'))));

router.post('/:id/join', requireClass, wrap(async (req, res) => {
  if (req.game.state === 'over') return res.status(409).json({ error: 'This quiz is over.' });
  const { rowCount } = await query('INSERT INTO quiz_players (game_id, student_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [req.game.id, req.userId]);
  if (rowCount) tell(req.game.id, 'host');
  return res.json(await watch(req, req.game.id, 'student'));
}));

// { question, choice }. The first answer counts; nobody is told whether it was right before the question closes.
router.post('/:id/answer', requireClass, wrap(async (req, res) => {
  const { question, choice } = req.body;
  const q = Number.isInteger(question) ? req.game.questions[question] : null;
  if (!q || !Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return res.status(400).json({ error: 'Choose one of the answers.' });
  if (!(await answer(req.game, req.userId, question, choice))) {
    const { rowCount } = await query('SELECT 1 FROM quiz_answers WHERE game_id = $1 AND student_id = $2 AND question = $3', [req.game.id, req.userId, question]);
    return res.status(409).json({ error: rowCount ? 'You have answered this question already.' : 'This question is not open.' });
  }
  const g = await findGame(req.game.id); // closes the question if this was the last answer
  if (g.state === 'question') tell(g.id, 'host');
  return res.json(await watch(req, g.id, 'student'));
}));

export default router;
