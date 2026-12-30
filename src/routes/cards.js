import { Router } from 'express';
import { query } from '../db.js';
import { requireApproved, requireAuth, wrap } from '../auth.js';
import { visiblePapers } from '../scope.js';

const router = Router();
router.use(requireAuth, requireApproved);
router.use(wrap(async (req, res, next) => {
  req.papers = await visiblePapers(req.userId, req.role);
  next();
}));

// Days until a card comes back, by the box it is in after the answer.
const GAP_DAYS = { 1: 0, 2: 1, 3: 3, 4: 7, 5: 21 };
const intParam = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);
const visibleSubject = 'EXISTS (SELECT 1 FROM papers p WHERE p.subject_id = c.subject_id AND p.number = ANY($PAPERS))';

// Decks per subject and topic: how many cards, how many are due now, how many are mastered (box 5).
router.get('/', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT c.subject_id, s.name AS subject_name, c.chapter, count(*)::int AS cards,
            count(*) FILTER (WHERE cp.card_id IS NULL OR cp.due_at <= now())::int AS due,
            count(*) FILTER (WHERE cp.box = 5)::int AS mastered
       FROM cards c
       JOIN subjects s ON s.id = c.subject_id
       LEFT JOIN card_progress cp ON cp.card_id = c.id AND cp.user_id = $1
      WHERE ${visibleSubject.replace('$PAPERS', '$2')}
      GROUP BY c.subject_id, s.name, c.chapter ORDER BY c.subject_id, c.chapter`,
    [req.userId, req.papers],
  );
  // A topic is called by its note's title, or by its chapter name in the subject's papers.
  const titles = await query(
    `SELECT p.subject_id, c.number AS chapter, min(c.name) AS title FROM chapters c JOIN papers p ON p.number = c.paper
      WHERE p.subject_id = ANY($1) AND NOT p.hidden GROUP BY 1, 2
     UNION ALL SELECT subject_id, chapter, title FROM notes WHERE subject_id = ANY($1)`,
    [[...new Set(rows.map((r) => r.subject_id))]],
  );
  const title = new Map(titles.rows.map((t) => [`${t.subject_id}:${t.chapter}`, t.title]));
  res.json({ decks: rows.map((r) => ({ ...r, title: title.get(`${r.subject_id}:${r.chapter}`) || `Topic ${r.chapter}` })) });
}));

// The cards to study now in a topic (or in the whole subject when no chapter is given): new and due cards,
// the ones furthest overdue first, at most 20 at a time.
router.get('/:subject', wrap(async (req, res) => {
  const subjectId = intParam(req.params.subject);
  if (subjectId === null) return res.status(400).json({ error: 'That deck is not valid.' });
  const params = [req.userId, req.papers, subjectId];
  let chapter = '';
  if (req.query.chapter !== undefined) {
    const n = intParam(req.query.chapter);
    if (n === null) return res.status(400).json({ error: 'That topic is not valid.' });
    params.push(n);
    chapter = 'AND c.chapter = $4';
  }
  const { rows } = await query(
    `SELECT c.id, c.chapter, c.front, c.back, coalesce(cp.box, 0) AS box
       FROM cards c LEFT JOIN card_progress cp ON cp.card_id = c.id AND cp.user_id = $1
      WHERE c.subject_id = $3 ${chapter} AND ${visibleSubject.replace('$PAPERS', '$2')}
        AND (cp.card_id IS NULL OR cp.due_at <= now())
      ORDER BY cp.due_at NULLS LAST, c.chapter, c.id
      LIMIT 20`,
    params,
  );
  res.json({ cards: rows });
}));

// { known: true|false } after the student turns a card over and says whether they knew it.
router.post('/:id/review', wrap(async (req, res) => {
  const id = intParam(req.params.id);
  if (id === null || typeof req.body.known !== 'boolean') return res.status(400).json({ error: 'That review is not valid.' });
  const found = await query(
    `SELECT c.id, coalesce(cp.box, 1) AS box, (cp.card_id IS NOT NULL) AS seen
       FROM cards c LEFT JOIN card_progress cp ON cp.card_id = c.id AND cp.user_id = $1
      WHERE c.id = $2 AND ${visibleSubject.replace('$PAPERS', '$3')}`,
    [req.userId, id, req.papers],
  );
  if (!found.rowCount) return res.status(404).json({ error: 'Card not found.' });
  const was = found.rows[0].seen ? found.rows[0].box : 1;
  const box = req.body.known ? Math.min(5, was + 1) : 1;
  await query(
    `INSERT INTO card_progress (user_id, card_id, box, due_at, reviewed_at)
     VALUES ($1, $2, $3, now() + make_interval(days => $4), now())
     ON CONFLICT (user_id, card_id) DO UPDATE SET box = EXCLUDED.box, due_at = EXCLUDED.due_at, reviewed_at = now()`,
    [req.userId, id, box, GAP_DAYS[box]],
  );
  res.json({ box });
}));

export default router;
