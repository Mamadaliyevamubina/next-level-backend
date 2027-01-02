import { Router } from 'express';
import { query } from '../db.js';
import { requireApproved, requireAuth, requireStudent, wrap } from '../auth.js';
import { DAY_CAP, DUEL_POINTS, GUESSES, LEAGUES, PAIR_COUNT, SETTLED, STAY_NEEDS, TITLES, UP_NEEDS, arena, card, why } from '../arena.js';
import { DUEL_HOURS, DUEL_MINUTES, DUEL_QUESTIONS, pickQuestions, settleDuels } from '../duels.js';
import { homeworkFirst } from '../homeworkFirst.js';
import { todayHere } from '../learning.js';

// The competition: ratings, leagues, duels and awards (see arena.js and duels.js). Everybody with an approved account
// sees the tables, teachers too. Only students take part.
const router = Router();
router.use(requireAuth, requireApproved);

const idOf = (v) => (/^\d{1,9}$/.test(v) ? Number(v) : 0);
const RULES = { up: UP_NEEDS, stay: STAY_NEEDS, day: DAY_CAP, hours: DUEL_HOURS, minutes: DUEL_MINUTES, questions: DUEL_QUESTIONS, count: PAIR_COUNT, duel: DUEL_POINTS, guesses: GUESSES - 1, settled: SETTLED, titles: TITLES };

// My place, for the top of every page: rating, league, who is just ahead, and what happened last week.
router.get('/me', requireStudent, wrap(async (req, res) => {
  const s = await arena();
  const p = s.players.get(req.userId);
  const list = s.leagues[p.league];
  const i = list.findIndex((x) => x.id === p.id);
  const ahead = [...list].reverse().find((x) => x.points > list[i].points);
  const last = p.leagues[p.leagues.length - 1];
  const rated = [...s.players.values()].filter((x) => !x.new).sort((a, b) => b.rating - a.rating);
  const { rows: [{ waiting }] } = await query(
    `SELECT count(*)::int AS waiting FROM duels WHERE settled_at IS NULL AND (
       (opponent_id = $1 AND opponent_started IS NULL) OR (challenger_id = $1 AND challenger_started IS NULL)) AND created_at > now() - interval '${DUEL_HOURS} hours'`, [p.id]);
  const lastWeek = s.past[0]?.week;
  res.json({
    ...card(p), today_change: p.today_change, rank: p.new ? null : 1 + rated.filter((x) => x.rating > p.rating).length, ranked: rated.length,
    league_name: LEAGUES[p.league], place: list[i].place, of: list.length, points: list[i].points, go: list[i].go,
    ahead: ahead ? { name: s.players.get(ahead.id).name, points: ahead.points } : null,
    streak: p.streak || 0, today: p.today || 0, duels_waiting: waiting, ends: s.ends, rules: RULES,
    last: last && last.week === lastWeek ? { ...last, name: LEAGUES[last.league], now: LEAGUES[p.league] } : null,
    awards: p.awards.filter((a) => a.week === lastWeek),
  });
}));

// The rules in numbers, for everybody who reads them.
router.get('/rules', (req, res) => res.json(RULES));

// Where the points of this week came from, and what moved the rating. Each student for themselves, teachers for anybody.
router.get('/why/:id', wrap(async (req, res) => {
  const mine = req.params.id === 'me' || idOf(req.params.id) === req.userId;
  if (!mine && req.role === 'student') return res.status(403).json({ error: 'Only the student and the teachers can see this.' });
  const d = await why(mine ? req.userId : idOf(req.params.id));
  if (!d) return res.status(404).json({ error: 'Student not found.' });
  const { rows } = await query('SELECT q.id, q.label, q.subtopic, s.name AS subject FROM questions q JOIN papers p ON p.number = q.paper LEFT JOIN subjects s ON s.id = p.subject_id WHERE q.id = ANY($1)', [d.log.map((x) => x.question_id).filter(Boolean)]);
  const about = new Map(rows.map((r) => [r.id, r]));
  return res.json({ ...d, rules: RULES, log: d.log.map((x) => (x.question_id ? { ...x, topic: about.get(x.question_id)?.subtopic || about.get(x.question_id)?.label, subject: about.get(x.question_id)?.subject } : x)) });
}));

// A list in order, with places: equal values share one.
const placed = (list, value) => {
  const rows = list.map((x) => ({ x, v: value(x) })).sort((a, b) => b.v - a.v || a.x.name.localeCompare(b.x.name, 'en', { numeric: true }));
  return rows.map(({ x }) => ({ ...x, place: 1 + rows.findIndex((y) => y.v === value(x)) }));
};
const classOf = (s, name) => (typeof name === 'string' && name ? [...s.players.values()].filter((p) => p.class_name === name) : null);

// The classes this week, by points for each student, so that big and small classes are equal.
function classTable(s) {
  const classes = new Map();
  for (const p of s.players.values()) {
    if (!p.class_name) continue;
    const c = classes.get(p.class_name) || { name: p.class_name, students: 0, active: 0, points: 0 };
    c.students += 1; c.points += p.week.points; c.active += p.week.points > 0 ? 1 : 0;
    classes.set(p.class_name, c);
  }
  return placed([...classes.values()].map((c) => ({ ...c, average: Math.round((c.points / c.students) * 10) / 10 })), (c) => c.average);
}

// One class this week (?class=10A), all leagues together. Going up and down is decided in the leagues only.
router.get('/league/class', wrap(async (req, res) => {
  const s = await arena();
  const my = s.players.get(req.userId)?.class_name || null;
  const classes = classTable(s);
  const name = classes.find((c) => c.name === req.query.class)?.name || (classes.some((c) => c.name === my) ? my : classes[0]?.name) || null;
  const players = placed((classOf(s, name) || []).map((p) => ({ ...card(p), points: p.week.points, me: p.id === req.userId })), (p) => p.points);
  res.json({ class: name, mine: my, classes, players, ends: s.ends, rules: RULES });
}));

// One league this week (?league=0 to 5, or my own).
router.get('/league', wrap(async (req, res) => {
  const s = await arena();
  const mine = s.players.get(req.userId)?.league ?? null;
  const asked = /^[0-5]$/.test(req.query.league) ? Number(req.query.league) : mine ?? 0;
  res.json({
    league: asked, mine, ends: s.ends, rules: RULES,
    leagues: LEAGUES.map((name, i) => ({ name, players: s.leagues[i].length })),
    players: s.leagues[asked].map((x) => ({ ...card(s.players.get(x.id)), ...x, me: x.id === req.userId })),
  });
}));

// The other tables. Each: who is in it, and the number they are ordered by.
const BOARDS = {
  rating: { of: (p) => p.rating, who: (p) => !p.new },
  climb: { of: (p) => p.week.rating, who: (p) => p.week.rating > 0 },
  streak: { of: (p) => p.streak || 0 },
  fixer: { of: (p) => p.fixed },
  duels: { of: (p) => p.duels.won },
  awards: { of: (p) => p.awards.length },
};
router.get('/boards/:board', wrap(async (req, res) => {
  const board = Object.hasOwn(BOARDS, req.params.board) ? BOARDS[req.params.board] : null;
  if (!board) return res.status(404).json({ error: 'Not found.' });
  const s = await arena();
  const subjects = (await query('SELECT DISTINCT s.id, s.name FROM subjects s JOIN papers p ON p.subject_id = s.id AND NOT p.hidden ORDER BY s.name')).rows;
  const subject = req.params.board === 'rating' ? subjects.find((x) => String(x.id) === req.query.subject)?.id : undefined;
  const value = subject ? (p) => p.ratings.get(subject)?.rating ?? 0 : board.of;
  const inIt = subject ? (p) => (p.ratings.get(subject)?.answers || 0) >= 10 : board.who || ((p) => board.of(p) > 0);
  const inClass = classOf(s, req.query.class);
  const list = (inClass || [...s.players.values()]).filter(inIt).map((p) => ({ p, value: value(p) })).sort((a, b) => b.value - a.value || a.p.name.localeCompare(b.p.name));
  const rows = list.map((x) => ({ ...card(x.p), value: x.value, place: 1 + list.findIndex((y) => y.value === x.value), me: x.p.id === req.userId }));
  return res.json({ subjects, subject: subject || null, players: rows.slice(0, 100), me: rows.find((r) => r.me) || null });
}));

// The awards of this week so far, and the winners of the last weeks.
router.get('/awards', wrap(async (req, res) => {
  const s = await arena();
  const names = (awards) => Object.fromEntries(Object.entries(awards).map(([k, a]) => [k, a.ids ? { value: a.value, players: a.ids.map((id) => card(s.players.get(id))) } : a]));
  res.json({ current: names(s.current), past: s.past.slice(0, 8).map((w) => ({ week: w.week, awards: names(w.awards) })), ends: s.ends });
}));

// The rating and title behind every name on the site: { id: [rating, title, league] }. New ratings are left out.
router.get('/names', wrap(async (req, res) => {
  const s = await arena();
  res.json({ names: Object.fromEntries([...s.players.values()].filter((p) => !p.new).map((p) => [p.id, [p.rating, p.title, p.league]])) });
}));

// The competition part of a profile.
router.get('/players/:id', wrap(async (req, res) => {
  const s = await arena();
  const p = s.players.get(req.params.id === 'me' ? req.userId : idOf(req.params.id));
  if (!p) return res.status(404).json({ error: 'Student not found.' });
  const names = new Map((await query('SELECT id, name FROM subjects')).rows.map((r) => [r.id, r.name]));
  return res.json({
    ...card(p), answers: p.answers, peak: p.peak, league_name: LEAGUES[p.league], history: p.history.slice(-90).map(({ day, rating }) => ({ day, rating })),
    subjects: [...p.ratings].filter(([k]) => k !== 0).map(([id, r]) => ({ id, name: names.get(id), rating: r.rating, new: r.answers < 10 })).sort((a, b) => b.rating - a.rating),
    duels: p.duels, leagues: p.leagues.slice(-12).reverse().map((l) => ({ ...l, name: LEAGUES[l.league] })), awards: [...p.awards].reverse(), titles: TITLES,
  });
}));

// --- Duels ---
router.use('/duels', requireStudent);
const OPEN = `settled_at IS NULL AND created_at > now() - interval '${DUEL_HOURS} hours'`;
const DAY_DUELS = 10; // a student can ask for this many a day
const PAIR_DUELS = 10; // two students can meet this often in a day, but only the first two count (PAIR_COUNT in arena.js)
const NO_MEANS_NO = 2; // who said no this often today is not asked again by the same student

const isFriendly = async (me, other) => (me.met.get(`${await todayHere()}|${other}`) || 0) >= PAIR_COUNT;

const duelsOf = async (id) => (await query(
  `SELECT d.*, s.name AS subject, d.created_at + interval '${DUEL_HOURS} hours' AS until,
          CASE WHEN d.challenger_id = $1 THEN d.challenger_started ELSE d.opponent_started END AS started,
          CASE WHEN d.challenger_id = $1 THEN d.challenger_started ELSE d.opponent_started END + interval '${DUEL_MINUTES} minutes' < now() AS time_up,
          (SELECT count(DISTINCT t.question_id)::int FROM attempts t WHERE t.user_id = $1 AND t.question_id = ANY(d.questions)) AS answered
     FROM duels d JOIN subjects s ON s.id = d.subject_id
    WHERE $1 IN (d.challenger_id, d.opponent_id) ORDER BY d.created_at DESC LIMIT 60`, [id])).rows;

// A duel as one of its two players sees it. The score of the other stays hidden until both have played.
function seen(d, me, players) {
  const asked = d.challenger_id === me;
  const other = players.get(asked ? d.opponent_id : d.challenger_id);
  const mine = d.started && (d.time_up || d.answered >= d.questions.length);
  const result = !d.result ? null : ['void', 'declined', 'draw'].includes(d.result) ? d.result : (d.result === 'challenger') === asked ? 'won' : 'lost';
  return {
    id: d.id, subject: d.subject, subject_id: d.subject_id, other: other ? card(other) : null, asked, until: d.until, result, settled_at: d.settled_at,
    state: d.result ? 'over' : mine ? 'waiting' : d.started ? 'playing' : 'ready',
    size: d.questions.length, ...(d.result && result !== 'void' && result !== 'declined' && { score: asked ? d.challenger_score : d.opponent_score, other_score: asked ? d.opponent_score : d.challenger_score }),
  };
}

router.get('/duels', wrap(async (req, res) => {
  const s = await arena();
  const me = s.players.get(req.userId);
  const list = await duelsOf(req.userId);
  // Who can be asked: students with one of my subjects who allow it, those closest to my rating first.
  const { rows } = await query(
    `SELECT u.id, array_agg(ss.subject_id) AS subjects FROM users u JOIN student_subjects ss ON ss.student_id = u.id
      WHERE u.id <> $1 AND u.role = 'student' AND u.status = 'approved' AND coalesce(u.grade, 9) >= 9 AND coalesce((u.settings->>'duels')::boolean, true)
        AND ss.subject_id IN (SELECT subject_id FROM student_subjects WHERE student_id = $1)
        AND EXISTS (SELECT 1 FROM papers p WHERE p.subject_id = ss.subject_id AND NOT p.hidden) GROUP BY u.id`, [req.userId]);
  const names = new Map((await query('SELECT id, name FROM subjects')).rows.map((r) => [r.id, r.name]));
  const duels = await Promise.all(list.map(async (d) => ({
    ...seen(d, req.userId, s.players), change: me.changes.get(`duel-${d.id}`) ?? null,
    friendly: d.result ? me.friendly.has(d.id) : await isFriendly(me, d.challenger_id === me.id ? d.opponent_id : d.challenger_id),
  })));
  res.json({
    rules: RULES, record: me.duels, duels,
    opponents: rows.map((r) => ({ ...card(s.players.get(r.id)), subjects: r.subjects.map((id) => ({ id, name: names.get(id) })) }))
      .sort((a, b) => Math.abs(a.rating - me.rating) - Math.abs(b.rating - me.rating) || a.name.localeCompare(b.name)),
  });
}));

router.post('/duels', wrap(homeworkFirst), wrap(async (req, res) => {
  const opponent = Number.isInteger(req.body.opponent) ? req.body.opponent : 0;
  const subject = Number.isInteger(req.body.subject) ? req.body.subject : 0;
  const { rows: [o] } = await query(
    `SELECT u.id, coalesce((u.settings->>'duels')::boolean, true) AS open FROM users u
      WHERE u.id = $1 AND u.id <> $2 AND u.role = 'student' AND u.status = 'approved' AND coalesce(u.grade, 9) >= 9
        AND (SELECT count(*) FROM student_subjects WHERE subject_id = $3 AND student_id IN ($1, $2)) = 2`, [opponent, req.userId, subject]);
  if (!o) return res.status(400).json({ error: 'Choose a student who has this subject too.' });
  if (!o.open) return res.status(400).json({ error: 'This student does not want duels now.' });
  const { rows: [n] } = await query(
    `SELECT count(*) FILTER (WHERE challenger_id = $1 AND created_at > now() - interval '1 day')::int AS today,
            count(*) FILTER (WHERE $2 IN (challenger_id, opponent_id) AND created_at > now() - interval '1 day')::int AS pair,
            count(*) FILTER (WHERE opponent_id = $2 AND result = 'declined' AND created_at > now() - interval '1 day')::int AS no,
            count(*) FILTER (WHERE $2 IN (challenger_id, opponent_id) AND ${OPEN})::int AS open
       FROM duels WHERE $1 IN (challenger_id, opponent_id)`, [req.userId, opponent]);
  if (n.open) return res.status(409).json({ error: 'You two already have an open duel. Finish it first.' });
  if (n.no >= NO_MEANS_NO) return res.status(429).json({ error: 'This student said no twice today. Ask somebody else, or wait until tomorrow.' });
  if (n.pair >= PAIR_DUELS) return res.status(429).json({ error: `You two met ${PAIR_DUELS} times today. Ask somebody else, or wait until tomorrow.` });
  if (n.today >= DAY_DUELS) return res.status(429).json({ error: `You can ask for ${DAY_DUELS} duels a day.` });
  const questions = await pickQuestions(req.userId, opponent, subject);
  if (questions.length < DUEL_QUESTIONS) return res.status(400).json({ error: 'There are not enough new questions for both of you in this subject.' });
  const { rows: [d] } = await query('INSERT INTO duels (subject_id, challenger_id, opponent_id, questions) VALUES ($1, $2, $3, $4) RETURNING id', [subject, req.userId, opponent, questions]);
  return res.status(201).json({ id: d.id, friendly: await isFriendly((await arena()).players.get(req.userId), opponent) });
}));

const findDuel = async (req) => (await query(`SELECT *, ${OPEN} AS open FROM duels WHERE id = $1 AND $2 IN (challenger_id, opponent_id)`, [idOf(req.params.id), req.userId])).rows[0];

// Starting is also saying yes. From here the ten minutes run.
router.post('/duels/:id/start', wrap(async (req, res) => {
  const d = await findDuel(req);
  if (!d) return res.status(404).json({ error: 'Duel not found.' });
  const side = d.challenger_id === req.userId ? 'challenger' : 'opponent';
  if (!d[`${side}_started`]) {
    if (!d.open) return res.status(409).json({ error: 'This duel is over.' });
    return homeworkFirst(req, res, async () => {
      await query(`UPDATE duels SET ${side}_started = now() WHERE id = $1 AND ${side}_started IS NULL AND settled_at IS NULL`, [d.id]);
      return res.json({ ok: true });
    });
  }
  return res.json({ ok: true });
}));

// Saying no costs nothing.
router.post('/duels/:id/decline', wrap(async (req, res) => {
  const { rowCount } = await query("UPDATE duels SET settled_at = now(), result = 'declined' WHERE id = $1 AND opponent_id = $2 AND opponent_started IS NULL AND settled_at IS NULL", [idOf(req.params.id), req.userId]);
  return rowCount ? res.json({ ok: true }) : res.status(409).json({ error: 'You can no longer say no to this duel.' });
}));

// The five questions, only after Start, in the form of the question page's list.
router.get('/duels/:id/set', wrap(async (req, res) => {
  await settleDuels();
  const d = await findDuel(req);
  const started = d && (d.challenger_id === req.userId ? d.challenger_started : d.opponent_started);
  if (!started) return res.status(404).json({ error: 'Start the duel first.' });
  const { rows } = await query(
    `SELECT q.id, q.label, q.marks, q.paper, q.subtopic, e.label AS exam_label, f.awarded
       FROM unnest($1::text[]) WITH ORDINALITY AS l(id, n) JOIN questions q ON q.id = l.id
       LEFT JOIN exam_papers e ON e.code = q.exam_code LEFT JOIN first_attempts f ON f.question_id = q.id AND f.user_id = $2 ORDER BY l.n`, [d.questions, req.userId]);
  const { rows: [o] } = await query('SELECT name FROM users WHERE id = $1', [d.challenger_id === req.userId ? d.opponent_id : d.challenger_id]);
  return res.json({ key: `duel-${d.id}`, title: `Duel with ${o.name}`, questions: rows, ends: new Date(started.getTime() + DUEL_MINUTES * 60000) });
}));

export default router;
