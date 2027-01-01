import { Router } from 'express';
import { inTransaction, query } from '../db.js';
import { requireApproved, requireAuth, requireTeacher, wrap } from '../auth.js';
import { CARDS, ITEMS, NOTES, PAPERS, PLAN, PLAN_IDS, addDays, itemOf, today } from '../studyPlan.js';

// A private study group of teachers who prepare for AS Physics themselves. Only its members reach anything here: everybody
// else, admins too, gets the same "not found" as for an address that does not exist. Membership is checked on every request.
// Their answers are saved like any others (routes/practice.js), and class statistics and the competition count students only.
const router = Router();
router.use(requireAuth, requireApproved);

const wholeId = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : 0);
const MAX_LENGTH = 1000;
const PAGE = 60;

const membership = async (userId) => (await query(
  "SELECT m.*, u.role FROM study_group_members m JOIN users u ON u.id = m.user_id WHERE m.user_id = $1 AND u.role <> 'student'", [userId])).rows[0];
const isEmpty = async () => !(await query('SELECT 1 FROM study_group_members LIMIT 1')).rowCount;

// For the menu: is this account in the group, and how many messages are new. A super admin may start the group once.
router.get('/me', wrap(async (req, res) => {
  const me = await membership(req.userId);
  if (!me) return res.json({ member: false, ...(req.role === 'super_admin' && await isEmpty() && { can_start: true }) });
  const { rows: [n] } = await query('SELECT count(*)::int AS unread FROM study_group_messages WHERE id > $1 AND user_id <> $2', [me.last_read, req.userId]);
  return res.json({ member: true, unread: n.unread });
}));

router.post('/start', wrap(async (req, res) => {
  const done = req.role === 'super_admin' && await inTransaction(async (client) => {
    await client.query('LOCK TABLE study_group_members IN EXCLUSIVE MODE');
    if ((await client.query('SELECT 1 FROM study_group_members LIMIT 1')).rowCount) return false;
    await client.query('DELETE FROM study_group_messages'); // left from a group that everybody has left
    await client.query('INSERT INTO study_group_members (user_id, lead) VALUES ($1, true)', [req.userId]);
    return true;
  });
  if (!done) return res.status(404).json({ error: 'Not found.' });
  return res.status(201).json({ ok: true });
}));

router.use(wrap(async (req, res, next) => {
  req.member = await membership(req.userId);
  if (!req.member) return res.status(404).json({ error: 'Not found.' });
  next();
}), requireTeacher);
const leadOnly = (req, res, next) => (req.member.lead ? next() : res.status(403).json({ error: 'Only the person who leads the group can do that.' }));

// --- The plan ---
// Every item with its date for me (I may have moved it) and what I have done. Of the others only how far they are: no marks.
router.get('/plan', wrap(async (req, res) => {
  const members = (await query(
    `SELECT u.id, u.name, m.lead FROM study_group_members m JOIN users u ON u.id = m.user_id ORDER BY m.joined_at, u.id`)).rows;
  const ids = members.map((m) => m.id);
  const [done, moves, tries, cards] = await Promise.all([
    query('SELECT user_id, item, part FROM study_group_done WHERE user_id = ANY($1)', [ids]),
    query("SELECT item, to_char(day, 'YYYY-MM-DD') AS day FROM study_group_moves WHERE user_id = $1", [req.userId]),
    query('SELECT user_id, question_id, awarded, marks FROM first_attempts WHERE user_id = ANY($1) AND question_id = ANY($2)', [ids, PLAN_IDS]),
    query('SELECT card, due_at <= now() AS due FROM study_group_cards WHERE user_id = $1', [req.userId]),
  ]);
  const ticked = new Set(done.rows.map((r) => `${r.user_id} ${r.item} ${r.part}`));
  const tried = new Map(ids.map((id) => [id, new Map()]));
  for (const t of tries.rows) tried.get(t.user_id).set(t.question_id, t);
  const moved = new Map(moves.rows.map((r) => [r.item, r.day]));
  const has = (user, item, part) => (part === 'questions' ? item.questions.every((q) => tried.get(user).has(q)) : ticked.has(`${user} ${item.key} ${part}`));
  const items = ITEMS.map((i) => {
    const mine = (i.questions || []).map((q) => tried.get(req.userId).get(q)).filter(Boolean);
    return {
      ...i, date: moved.get(i.key) || i.date, planned: i.date,
      parts: Object.fromEntries(i.parts.map((p) => [p, has(req.userId, i, p)])),
      questions: i.questions && { total: i.questions.length, tried: mine.length, earned: mine.reduce((t, a) => t + a.awarded, 0), marks: mine.reduce((t, a) => t + a.marks, 0) },
    };
  });
  const seen = new Map(cards.rows.map((c) => [c.card, c.due]));
  res.json({
    today: today(), name: PLAN.name, lead: req.member.lead, me: req.userId, items,
    cards_due: CARDS.filter((c) => seen.get(c.id)).length,
    members: members.map((m) => ({
      ...m, tried: tried.get(m.id).size,
      finished: ITEMS.filter((i) => i.parts.length && i.parts.every((p) => has(m.id, i, p))).map((i) => i.key),
    })),
  });
}));

// { item, part, done }. The questions tick themselves when all of them are answered.
router.put('/done', wrap(async (req, res) => {
  const item = itemOf(req.body.item);
  const { part, done } = req.body;
  if (!item || !item.parts.includes(part) || part === 'questions' || typeof done !== 'boolean') return res.status(400).json({ error: 'That is not in the plan.' });
  await query(done ? 'INSERT INTO study_group_done (user_id, item, part) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING'
    : 'DELETE FROM study_group_done WHERE user_id = $1 AND item = $2 AND part = $3', [req.userId, item.key, part]);
  res.json({ ok: true });
}));

// { item, date } moves something for me only; date null puts it back.
router.put('/move', wrap(async (req, res) => {
  const item = itemOf(req.body.item);
  const { date } = req.body;
  if (!item?.parts.length) return res.status(400).json({ error: 'That cannot be moved.' });
  if (date === null) {
    await query('DELETE FROM study_group_moves WHERE user_id = $1 AND item = $2', [req.userId, item.key]);
    return res.json({ ok: true });
  }
  const real = typeof date === 'string' && /^\d{4}-\d\d-\d\d$/.test(date) && !Number.isNaN(Date.parse(date)) && addDays(date, 0) === date;
  if (!real || date < today() || date > ITEMS[ITEMS.length - 1].date) return res.status(400).json({ error: 'Choose a day from today until the last exam.' });
  await query(
    `INSERT INTO study_group_moves (user_id, item, day) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, item) DO UPDATE SET day = EXCLUDED.day`, [req.userId, item.key, date]);
  return res.json({ ok: true });
}));

// --- Questions ---
// Still wrong at my last try, newest first; and questions I got wrong about two weeks ago, once more. Both as they were when
// the day began, so the list does not change while I work through it.
const mistakes = async (userId) => (await query(
  `WITH t AS (
     SELECT a.question_id, a.awarded < a.marks AS wrong, (a.created_at AT TIME ZONE 'Asia/Tashkent')::date AS day, a.created_at, a.id
       FROM attempts a JOIN questions q ON q.id = a.question_id
      WHERE a.user_id = $1 AND q.paper = ANY($2) AND a.marked_by <> 'waiting' AND (a.created_at AT TIME ZONE 'Asia/Tashkent')::date < $3::date),
   last AS (SELECT DISTINCT ON (question_id) * FROM t ORDER BY question_id, created_at DESC, id DESC)
   SELECT l.question_id AS id FROM last l
    WHERE l.wrong OR (l.day < $3::date - 7 AND EXISTS (SELECT 1 FROM t WHERE t.question_id = l.question_id AND t.wrong AND t.day BETWEEN $3::date - 20 AND $3::date - 11))
    ORDER BY l.wrong DESC, l.created_at DESC LIMIT 30`, [userId, PAPERS, today()])).rows.map((r) => r.id);

// Ten questions for a review, the same for everybody: seven from Paper 1 and three from Paper 2, from the topics before it.
const mixed = async (date) => {
  const week = addDays(date, -4);
  const before = PLAN.days.filter((d) => d.date < week);
  const ids = (before.length ? before : PLAN.days.filter((d) => d.date < date)).flatMap((d) => d.questions);
  return (await query(
    `SELECT id FROM (SELECT id, paper, row_number() OVER (PARTITION BY paper ORDER BY md5(id || $2)) AS n FROM questions WHERE id = ANY($1)) q
      WHERE n <= CASE WHEN paper = $3 THEN 7 ELSE 3 END ORDER BY paper, n`, [ids, date, PAPERS[0]])).rows.map((r) => r.id);
};

// A list of questions to work through: d5 = a day of the plan, mistakes, x-2027-01-08 = the mix of that review,
// t-35-2 = a topic of a paper (without 2025, which is kept for the timed papers).
router.get('/sets/:key', wrap(async (req, res) => {
  const { key } = req.params;
  const topic = key.match(/^t-(\d+)-(\d+)$/);
  const mix = key.match(/^x-(\d{4}-\d\d-\d\d)$/);
  let ids = null;
  let title = '';
  if (key === 'mistakes') { ids = await mistakes(req.userId); title = 'My mistakes'; }
  else if (mix && itemOf(`r${mix[1]}`)) { ids = await mixed(mix[1]); title = 'Mixed questions'; }
  else if (topic && PAPERS.includes(Number(topic[1])) && PLAN.chapters[Number(topic[2]) - 1]) {
    ids = (await query("SELECT id FROM questions WHERE paper = $1 AND chapter = $2 AND session NOT LIKE '%25' ORDER BY subtopic, exam_code, id", [Number(topic[1]), Number(topic[2])])).rows.map((r) => r.id);
    title = `${PLAN.chapters[Number(topic[2]) - 1].name}, Paper ${Number(topic[1]) === PAPERS[0] ? 1 : 2}`;
  } else if (/^d\d+$/.test(key) && itemOf(key)) { ids = itemOf(key).questions; title = itemOf(key).title; }
  if (!ids) return res.status(404).json({ error: 'Not found.' });
  const { rows } = await query(
    `SELECT q.id, q.label, q.marks, q.paper, q.subtopic, e.label AS exam_label, la.awarded
       FROM unnest($1::text[]) WITH ORDINALITY AS l(id, n) JOIN questions q ON q.id = l.id
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN latest_attempts la ON la.question_id = q.id AND la.user_id = $2
      ORDER BY l.n`, [ids, req.userId]);
  return res.json({ key, title, questions: rows });
}));

router.get('/practice', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT q.paper, q.chapter, count(*)::int AS questions, count(la.id)::int AS tried, coalesce(sum(la.awarded), 0)::int AS earned, coalesce(sum(la.marks), 0)::int AS marks
       FROM questions q LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $1
      WHERE q.paper = ANY($2) AND q.session NOT LIKE '%25' GROUP BY 1, 2`, [req.userId, PAPERS]);
  res.json({
    chapters: PLAN.chapters.map((c) => ({ ...c, papers: PAPERS.map((p) => rows.find((r) => r.paper === p && r.chapter === c.number)).filter(Boolean) })),
    mistakes: (await mistakes(req.userId)).length,
  });
}));

// --- Notes and flashcards ---
router.get('/notes', (req, res) => res.json({ notes: NOTES }));

const GAP_DAYS = [0, 0, 1, 3, 7, 21]; // days until a card comes back, by its box
// Cards to study now: ?day=5 what was learnt up to that day, this day's first; ?chapter=2 a topic; nothing = all that are due.
router.get('/cards', wrap(async (req, res) => {
  const mine = new Map((await query('SELECT card, box, due_at <= now() AS due FROM study_group_cards WHERE user_id = $1', [req.userId])).rows.map((r) => [r.card, r]));
  const day = wholeId(req.query.day);
  const chapter = wholeId(req.query.chapter);
  const open = CARDS.filter((c) => mine.get(c.id)?.due ?? true);
  const list = day ? [...open.filter((c) => c.day === day), ...open.filter((c) => c.day < day && mine.has(c.id))]
    : chapter ? open.filter((c) => c.chapter === chapter) : open.filter((c) => mine.has(c.id));
  const decks = PLAN.chapters.map((c) => {
    const cards = CARDS.filter((x) => x.chapter === c.number);
    return { chapter: c.number, name: c.name, cards: cards.length, due: cards.filter((x) => mine.get(x.id)?.due ?? true).length, known: cards.filter((x) => mine.get(x.id)?.box === 5).length };
  });
  res.json({ cards: list.slice(0, 20), decks });
}));

router.post('/cards/:id', wrap(async (req, res) => {
  const card = CARDS.find((c) => c.id === req.params.id);
  if (!card || typeof req.body.known !== 'boolean') return res.status(400).json({ error: 'That card is not valid.' });
  const { rows: [old] } = await query('SELECT box FROM study_group_cards WHERE user_id = $1 AND card = $2', [req.userId, card.id]);
  const box = req.body.known ? Math.min(5, (old?.box || 1) + 1) : 1;
  await query(
    `INSERT INTO study_group_cards (user_id, card, box, due_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))
     ON CONFLICT (user_id, card) DO UPDATE SET box = EXCLUDED.box, due_at = EXCLUDED.due_at`, [req.userId, card.id, box, GAP_DAYS[box]]);
  res.json({ box });
}));

// --- Members: the lead adds and removes them ---
router.get('/teachers', leadOnly, wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.name, (SELECT string_agg(s.name, ', ' ORDER BY s.name) FROM teacher_subjects ts JOIN subjects s ON s.id = ts.subject_id WHERE ts.teacher_id = u.id) AS subjects
       FROM users u WHERE u.role <> 'student' AND u.status = 'approved' AND NOT EXISTS (SELECT 1 FROM study_group_members m WHERE m.user_id = u.id) ORDER BY u.name`);
  res.json({ teachers: rows });
}));
router.post('/members', leadOnly, wrap(async (req, res) => {
  // New members do not start with all the old messages as unread.
  const { rowCount } = await query(
    `INSERT INTO study_group_members (user_id, last_read) SELECT id, (SELECT coalesce(max(id), 0) FROM study_group_messages)
       FROM users WHERE id = $1 AND role <> 'student' AND status = 'approved' ON CONFLICT DO NOTHING`, [wholeId(req.body.user_id)]);
  if (!rowCount) return res.status(400).json({ error: 'Choose a teacher who is not in the group yet.' });
  return res.status(201).json({ ok: true });
}));
// Makes another member the lead instead of me.
router.put('/members/:id/lead', leadOnly, wrap(async (req, res) => {
  const ok = await inTransaction(async (client) => {
    await client.query('LOCK TABLE study_group_members IN EXCLUSIVE MODE');
    if (!(await client.query('SELECT 1 FROM study_group_members WHERE user_id = $1', [wholeId(req.params.id)])).rowCount) return false;
    await client.query('UPDATE study_group_members SET lead = (user_id = $1)', [wholeId(req.params.id)]);
    return true;
  });
  return ok ? res.json({ ok }) : res.status(404).json({ error: 'That person is not in the group.' });
}));
// The lead removes anybody; a member may leave. The lead leaves last, or hands the group over first.
router.delete('/members/:id', wrap(async (req, res) => {
  const id = wholeId(req.params.id);
  if (id !== req.userId && !req.member.lead) return res.status(403).json({ error: 'Only the person who leads the group can do that.' });
  const ok = await inTransaction(async (client) => {
    await client.query('LOCK TABLE study_group_members IN EXCLUSIVE MODE');
    const { rows } = await client.query('SELECT user_id, lead FROM study_group_members');
    if (rows.some((r) => r.user_id === id && r.lead) && rows.length > 1) return false;
    await client.query('DELETE FROM study_group_members WHERE user_id = $1', [id]);
    return true;
  });
  return ok ? res.json({ ok }) : res.status(409).json({ error: 'Make another member the lead first.' });
}));

// --- Group chat: the newest messages, or the ones before ?before= ---
router.get('/messages', wrap(async (req, res) => {
  const before = wholeId(req.query.before) || 2147483647;
  const { rows } = await query(
    `SELECT m.id, m.user_id, u.name, m.body, m.created_at FROM study_group_messages m JOIN users u ON u.id = m.user_id
      WHERE m.id < $1 ORDER BY m.id DESC LIMIT ${PAGE}`, [before]);
  if (rows[0] && !req.query.before) await query('UPDATE study_group_members SET last_read = greatest(last_read, $2) WHERE user_id = $1', [req.userId, rows[0].id]);
  res.json({ messages: rows.reverse(), more: rows.length === PAGE });
}));
router.post('/messages', wrap(async (req, res) => {
  const body = typeof req.body.body === 'string' ? req.body.body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (!body) return res.status(400).json({ error: 'Write a message first.' });
  if (body.length > MAX_LENGTH) return res.status(400).json({ error: `A message can have up to ${MAX_LENGTH} characters.` });
  const { rows: [n] } = await query("SELECT count(*)::int AS n FROM study_group_messages WHERE user_id = $1 AND created_at > now() - interval '30 seconds'", [req.userId]);
  if (n.n >= 10) return res.status(429).json({ error: 'You are writing very fast. Wait a few seconds.' });
  const { rows: [m] } = await query('INSERT INTO study_group_messages (user_id, body) VALUES ($1, $2) RETURNING id', [req.userId, body]);
  return res.status(201).json(m);
}));
router.delete('/messages/:id', wrap(async (req, res) => {
  const { rowCount } = await query('DELETE FROM study_group_messages WHERE id = $1 AND (user_id = $2 OR $3)', [wholeId(req.params.id), req.userId, req.member.lead]);
  return rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'That message does not exist, or it is not yours.' });
}));

export default router;
