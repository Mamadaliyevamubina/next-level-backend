import express, { Router } from 'express';
import { query } from '../db.js';
import { requireApproved, requireAuth, requireStudent, requireTeacher, wrap } from '../auth.js';
import { gainFrom, learning } from '../learning.js';
import { visiblePapers } from '../scope.js';
import { changeFrom } from '../arena.js';

// Profiles of students, profile pictures, and who is online. Everybody with an approved account sees them, like the
// competition: names, classes, points, badges and calendars, never the marks of single answers.
const router = Router();
router.use(requireAuth, requireApproved);

const idOf = (v) => (/^\d{1,9}$/.test(v) ? Number(v) : 0);

// --- Profile pictures. The browser cuts them to a small square (about 5 KB), so the database stays small. ---
const PICTURE_BYTES = 25_000;

router.put('/picture', express.raw({ type: 'image/*', limit: '30kb' }), wrap(async (req, res) => {
  const image = req.body;
  if (!Buffer.isBuffer(image) || !image.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return res.status(400).json({ error: 'That is not a picture.' });
  if (image.length > PICTURE_BYTES) return res.status(413).json({ error: 'This picture is too big. Choose another one.' });
  await query(
    'INSERT INTO profile_pictures (user_id, image) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, updated_at = now()',
    [req.userId, image]);
  return res.json({ ok: true });
}));

// My own picture, or for teachers one of a student that does not belong here.
router.delete('/picture', wrap(async (req, res) => {
  await query('DELETE FROM profile_pictures WHERE user_id = $1', [req.userId]);
  res.json({ ok: true });
}));
router.delete('/:id/picture', requireTeacher, wrap(async (req, res) => {
  await query("DELETE FROM profile_pictures p USING users u WHERE u.id = p.user_id AND p.user_id = $1 AND u.role = 'student'", [idOf(req.params.id)]);
  res.json({ ok: true });
}));

// Several at once (?ids=1,2,3), so a list of a whole class is one request → { id: base64 }.
router.get('/pictures', wrap(async (req, res) => {
  const ids = [...new Set(String(req.query.ids || '').split(',').map(idOf).filter(Boolean))].slice(0, 100);
  const { rows } = await query('SELECT user_id, image FROM profile_pictures WHERE user_id = ANY($1)', [ids]);
  res.json({ pictures: Object.fromEntries(rows.map((r) => [r.user_id, r.image.toString('base64')])) });
}));

// --- Who is online. Each open page says "I am here" about once a minute. It is kept in memory only: no history. ---
const here = new Map(); // student id → { at, question, subject, work }
const ONLINE_MS = 100_000;
const SOLVING_MS = 15 * 60_000; // a question left open longer than this is no longer "solving"

router.post('/here', wrap(async (req, res) => {
  const now = Date.now();
  if (req.role === 'student') {
    const question = typeof req.body.question === 'string' ? req.body.question.slice(0, 80) : null;
    const work = ['assignment', 'test'].includes(req.body.work) ? req.body.work : null;
    const old = here.get(req.userId);
    const same = old && old.question === question && old.work === work;
    const subject = !question ? null : same ? old.subject
      : (await query('SELECT s.name FROM questions q JOIN papers p ON p.number = q.paper JOIN subjects s ON s.id = p.subject_id WHERE q.id = $1', [question])).rows[0]?.name || null;
    const { rows: [me] } = await query("SELECT coalesce((settings->>'showOnline')::boolean, true) AS show FROM users WHERE id = $1", [req.userId]);
    here.set(req.userId, { show: me.show, question, subject, work, since: same ? old.since : now, from: old && now - old.at < ONLINE_MS ? old.from : now, at: now });
  }
  for (const [id, h] of here) if (now - h.at > ONLINE_MS) here.delete(id);
  const others = [...here].filter(([id, h]) => h.show && id !== req.userId);
  res.json({ online: others.length });
}));

router.get('/online', wrap(async (req, res) => {
  const now = Date.now();
  const ids = [...here].filter(([, h]) => now - h.at <= ONLINE_MS).map(([id]) => id);
  const { rows } = await query(
    `SELECT u.id, u.name, u.class_name FROM users u
      WHERE u.id = ANY($1) AND u.role = 'student' AND u.status = 'approved' AND coalesce((u.settings->>'showOnline')::boolean, true) ORDER BY u.name`, [ids]);
  const { rows: [me] } = await query('SELECT class_name FROM users WHERE id = $1', [req.userId]);
  res.json({
    my_class: req.role === 'student' ? me.class_name : '',
    students: rows.map((u) => {
      const h = here.get(u.id);
      const solving = Boolean(h?.question || h?.work) && now - h.since < SOLVING_MS;
      return { ...u, me: u.id === req.userId, solving, subject: solving ? h.subject : null, work: solving ? h.work : null, minutes: Math.round((now - (h?.from || now)) / 60000) };
    }),
  });
}));

// What an answer I just sent gave me.
router.get('/gain/:attempt', requireStudent, wrap(async (req, res) => {
  const id = idOf(req.params.attempt);
  const gain = await gainFrom(req.userId, id);
  res.json({ ...gain, arena: await changeFrom(req.userId, id, gain.gained) });
}));

router.get('/:id', wrap(async (req, res) => {
  const id = req.params.id === 'me' ? req.userId : idOf(req.params.id);
  const { rows: [user] } = await query(
    "SELECT id, name, class_name, grade, created_at, settings->>'dailyGoal' AS goal FROM users WHERE id = $1 AND role = 'student' AND status = 'approved' AND ($2 OR coalesce(grade, 9) >= 9)", [id, req.role !== 'student']);
  if (!user) return res.status(404).json({ error: 'Student not found.' });
  const { questions, ...data } = await learning(id);
  const own = id === req.userId;
  const out = { user: { id: user.id, name: user.name, class_name: user.class_name, grade: user.grade, created_at: user.created_at }, own, ...data };
  if (own) {
    out.goal = Number(user.goal) || 10;
    // Mistakes that can be put right today, the oldest first.
    const papers = new Set(await visiblePapers(req.userId, req.role));
    const redo = questions.filter((q) => q.best < q.marks && q.last < data.date && papers.has(q.paper) && !q.hidden).sort((a, b) => a.ms - b.ms);
    out.redo = { count: redo.length, next: redo[0]?.question_id || null };
  }
  return res.json(out);
}));

export default router;
