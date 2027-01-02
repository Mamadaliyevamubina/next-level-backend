import { EventEmitter } from 'node:events';
import { query } from './db.js';

// The live quiz. The teacher moves the game on: lobby → question → reveal → question … → over. A question closes by
// itself when its time is up or everybody has answered. All times are the database's, never the student's device.
export const READ_SECONDS = 4; // everybody reads the question before the answers open
const GRACE_MS = 700; // an answer sent in the last moment, over a slow connection
const OPEN_HOURS = 3; // a game the teacher forgot to end
const WAIT_MS = 20000;
export const TIMES = [10, 15, 20, 30, 45, 60, 90, 120];

// --- The questions of a quiz ---
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max + 1) : '');

// { title, questions } as it is saved, or { error }.
export function readQuiz(body) {
  const title = text(body?.title, 100);
  if (!title || title.length > 100) return { error: 'Give the quiz a name of at most 100 letters.' };
  if (!Array.isArray(body.questions) || body.questions.length > 50) return { error: 'A quiz has at most 50 questions.' };
  const questions = [];
  for (const [i, q] of body.questions.entries()) {
    const at = `Question ${i + 1}: `;
    const words = text(q?.text, 300);
    if (!words) return { error: `${at}write the question.` };
    if (words.length > 300) return { error: `${at}the question is too long (300 letters at most).` };
    if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 4) return { error: `${at}give 2 to 4 answers.` };
    const options = q.options.map((o) => text(o, 120));
    if (options.some((o) => !o || o.length > 120)) return { error: `${at}every answer needs 1 to 120 letters.` };
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return { error: `${at}two answers are the same.` };
    if (!Number.isInteger(q.right) || q.right < 0 || q.right >= options.length) return { error: `${at}choose the right answer.` };
    const why = text(q.why, 300);
    if (why.length > 300) return { error: `${at}the explanation is too long (300 letters at most).` };
    questions.push({ text: words, options, right: q.right, seconds: TIMES.includes(q.seconds) ? q.seconds : 20, why });
  }
  return { title, questions };
}

export const shuffled = (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
export const isYesNo = (options) => options.length === 2 && options.every((o) => /^(true|false|yes|no)$/i.test(o));

// The copy a game is played with: answers in a new order every time, and the questions too if the teacher wants.
export function gameCopy(questions, mixQuestions) {
  return (mixQuestions ? shuffled(questions) : questions).map((q) => {
    if (isYesNo(q.options)) return q;
    const order = shuffled(q.options.map((_, i) => i));
    return { ...q, options: order.map((i) => q.options[i]), right: order.indexOf(q.right) };
  });
}

// --- Waiting for news ---
// A device asks "what is new since this?" and the answer comes the moment something changes (or after 20 seconds).
// That is fast for the class and needs few requests: a whole school shares one address.
const news = new EventEmitter().setMaxListeners(0);
export const tell = (gameId, who = 'all') => news.emit(String(gameId), who);

export function untilNews(req, gameId, role, ms) {
  return new Promise((done) => {
    let timer;
    const end = () => { clearTimeout(timer); news.off(String(gameId), heard); req.res.off('close', end); done(); };
    const heard = (who) => (who === 'all' || who === role) && end();
    timer = setTimeout(end, Math.max(50, ms));
    news.on(String(gameId), heard);
    req.res.on('close', end);
  });
}

// --- The game ---
const GAME_SQL = `SELECT g.*, t.name AS teacher,
    (extract(epoch FROM g.opens_at - now()) * 1000)::int AS opens_in, (extract(epoch FROM g.closes_at - now()) * 1000)::int AS closes_in,
    g.state <> 'over' AND g.created_at < now() - interval '${OPEN_HOURS} hours' AS old
  FROM quiz_games g JOIN users t ON t.id = g.teacher_id WHERE g.id = $1`;

export async function findGame(id) {
  const load = async () => (await query(GAME_SQL, [id])).rows[0];
  let g = await load();
  if (!g) return null;
  if (g.old) {
    await query("UPDATE quiz_games SET state = 'over' WHERE id = $1", [id]);
    g = await load();
  } else if (g.state === 'question') {
    const { rowCount } = await query(
      `UPDATE quiz_games g SET state = 'reveal' WHERE id = $1 AND state = 'question' AND current = $2 AND (
         closes_at + interval '${GRACE_MS} milliseconds' < now() OR (
           EXISTS (SELECT 1 FROM quiz_players WHERE game_id = g.id) AND
           (SELECT count(*) FROM quiz_players WHERE game_id = g.id) = (SELECT count(*) FROM quiz_answers WHERE game_id = g.id AND question = g.current)))`, [id, g.current]);
    if (rowCount) { tell(id); g = await load(); } else if (g.closes_in < -GRACE_MS) g = await load();
  }
  return g;
}

// Everybody in the game with their points, in order. Equal points share a place.
export async function tableOf(g) {
  const shown = g.state === 'question' ? g.current : g.current + 1; // the running question stays secret until it closes
  const { rows } = await query(
    `SELECT u.id, u.name, coalesce(sum(a.points) FILTER (WHERE a.question < $2), 0)::int AS score,
            count(*) FILTER (WHERE a.correct AND a.question < $2)::int AS right, coalesce(bool_or(a.question = $3), false) AS answered,
            coalesce(sum(a.points) FILTER (WHERE a.question = $2 - 1), 0)::int AS gained,
            $2 - 1 - coalesce(max(x.n) FILTER (WHERE x.n < $2 AND a.correct IS NOT TRUE), -1)::int AS streak
       FROM quiz_players p JOIN users u ON u.id = p.student_id CROSS JOIN generate_series(0, greatest($3, 0)) AS x(n)
       LEFT JOIN quiz_answers a ON a.game_id = p.game_id AND a.student_id = p.student_id AND a.question = x.n
      WHERE p.game_id = $1 GROUP BY u.id ORDER BY score DESC, u.name`, [g.id, shown, g.current]);
  return rows.map((r) => ({ ...r, place: 1 + rows.findIndex((x) => x.score === r.score) }));
}

const common = (g) => ({
  id: g.id, title: g.title, class_name: g.class_name, teacher: g.teacher, state: g.state, current: g.current, total: g.questions.length, speed: g.speed,
  ...((g.state === 'question' || g.state === 'reveal') && { question: { text: g.questions[g.current].text, options: g.questions[g.current].options, seconds: g.questions[g.current].seconds } }),
  ...(g.state === 'question' && { opens_in: g.opens_in, closes_in: g.closes_in }),
});

// What one student may know. The right answer is not in it before the question has closed.
async function studentView(g, studentId) {
  const table = await tableOf(g);
  const me = table.find((r) => r.id === studentId);
  const view = { ...common(g), key: `${g.state}.${g.current}`, joined: Boolean(me), players: table.length };
  if (!me) return view;
  const { rows } = await query('SELECT question, choice, correct, points FROM quiz_answers WHERE game_id = $1 AND student_id = $2 ORDER BY question', [g.id, studentId]);
  const mine = rows.find((r) => r.question === g.current);
  const next = table.filter((r) => r.score > me.score).pop(); // the one just in front
  view.me = { score: me.score, place: me.place, right: me.right, streak: me.streak, ahead: next ? { name: next.name, by: next.score - me.score } : null };
  if (g.state === 'question') view.choice = mine?.choice ?? null;
  if (g.state === 'reveal') view.result = { choice: mine?.choice ?? null, correct: mine?.correct || false, points: mine?.points || 0, right: g.questions[g.current].right, why: g.questions[g.current].why };
  if (g.state === 'over') {
    view.top = table.filter((r) => r.place <= 3 && r.score > 0).slice(0, 5).map(({ name, score, place }) => ({ name, score, place }));
    view.mistakes = g.questions.slice(0, g.current + 1).map((q, i) => ({ q, i, a: rows.find((r) => r.question === i) })).filter(({ a }) => !a?.correct)
      .map(({ q, a }) => ({ text: q.text, chose: a ? q.options[a.choice] : null, right: q.options[q.right], why: q.why }));
  }
  return view;
}

// What the teacher's screen shows. The class sees it too, so the answer is not in it before the question has closed.
async function hostView(g) {
  const table = await tableOf(g);
  const answered = table.filter((r) => r.answered).length;
  const view = { ...common(g), players: table, answered, key: `${g.state}.${g.current}.${table.length}.${g.state === 'question' ? answered : 0}` };
  if (g.state === 'reveal' || g.state === 'over') {
    const { rows } = await query('SELECT question, choice, count(*)::int AS n FROM quiz_answers WHERE game_id = $1 GROUP BY 1, 2', [g.id]);
    const chose = (i) => g.questions[i].options.map((_, o) => rows.find((r) => r.question === i && r.choice === o)?.n || 0);
    if (g.state === 'reveal') Object.assign(view, { right: g.questions[g.current].right, why: g.questions[g.current].why, chose: chose(g.current) });
    else view.questions = g.questions.slice(0, g.current + 1).map((q, i) => ({ text: q.text, options: q.options, right: q.right, why: q.why, chose: chose(i) }));
  }
  return view;
}

// Answers now, or as soon as the view differs from the key the device already has.
export async function watch(req, gameId, role) {
  const asked = typeof req.query.key === 'string' ? req.query.key : '';
  const view = async () => {
    const g = await findGame(gameId);
    if (!g) return null;
    return { g, v: role === 'host' ? await hostView(g) : await studentView(g, req.userId) };
  };
  let now = await view();
  const end = Date.now() + WAIT_MS;
  while (asked && now && now.v.key === asked && now.v.state !== 'over' && Date.now() < end && !req.res.destroyed) {
    const left = now.v.state === 'question' ? now.v.closes_in + GRACE_MS + 60 : WAIT_MS;
    await untilNews(req, gameId, role, Math.min(left, end - Date.now()));
    now = await view();
  }
  return now?.v ?? null;
}

// Open games by class, read at most every two seconds however many students ask.
let open = { at: 0, games: null };
export const forgetOpen = () => { open = { at: 0, games: null }; };
export function openGames() {
  if (Date.now() - open.at > 2000) {
    open = { at: Date.now(), games: query(
      `SELECT g.id, g.title, g.class_name, t.name AS teacher FROM quiz_games g JOIN users t ON t.id = g.teacher_id
        WHERE g.state <> 'over' AND g.created_at > now() - interval '${OPEN_HOURS} hours' ORDER BY g.id DESC`).then((r) => r.rows) };
    open.games.catch(forgetOpen);
  }
  return open.games;
}

// One answer for each question, only while it is open, only from somebody in the game.
export async function answer(g, studentId, question, choice) {
  const q = g.questions[question];
  const right = q?.right === choice;
  const { rowCount } = await query(
    `INSERT INTO quiz_answers (game_id, student_id, question, choice, correct, points, ms)
     SELECT g.id, $2::int, $3::int, $4::int, $5::boolean, CASE WHEN NOT $5::boolean THEN 0 WHEN NOT g.speed THEN 1000
              ELSE round(1000 - 500 * least(1, extract(epoch FROM now() - g.opens_at) / extract(epoch FROM g.closes_at - g.opens_at))) END,
            round(extract(epoch FROM now() - g.opens_at) * 1000)
       FROM quiz_games g JOIN quiz_players p ON p.game_id = g.id AND p.student_id = $2
      WHERE g.id = $1 AND g.state = 'question' AND g.current = $3 AND now() >= g.opens_at AND now() <= g.closes_at + interval '${GRACE_MS} milliseconds'
     ON CONFLICT DO NOTHING`, [g.id, studentId, question, choice, right]);
  return rowCount > 0;
}
