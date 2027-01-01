import { Router } from 'express';
import { query } from '../db.js';
import { requireApproved, requireAuth, requireTeacher, wrap } from '../auth.js';
import { visiblePapers } from '../scope.js';

const router = Router();
router.use(requireAuth, requireApproved);

// Notes of the subjects whose papers this account can see (same rule as the practice questions).
router.use(wrap(async (req, res, next) => {
  req.papers = await visiblePapers(req.userId, req.role);
  next();
}));

const LIMITS = { title: 200, summary: 1000, body: 60000 };
const intParam = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);

// The topics that have a note: the school's own, and topics where only students or teachers have shared one (empty body).
const TOPICS = `(SELECT subject_id, chapter, code, title, summary, body, updated_at FROM notes
  UNION ALL
  SELECT DISTINCT ON (p.subject_id, c.number) p.subject_id, c.number, '', c.name, '', '', NULL::timestamptz
    FROM chapters c JOIN papers p ON p.number = c.paper AND NOT p.hidden
   WHERE EXISTS (SELECT 1 FROM class_notes cn WHERE cn.subject_id = p.subject_id AND cn.chapter = c.number)
     AND NOT EXISTS (SELECT 1 FROM notes o WHERE o.subject_id = p.subject_id AND o.chapter = c.number))`;

// Every note of every visible subject with the questions on its topic, for the Notes page.
// "practise" is the paper to open for the topic: the first paper of the subject that has questions on it.
router.get('/', wrap(async (req, res) => {
  const subjects = await query(
    `SELECT s.id, s.code, s.name FROM subjects s
      WHERE (EXISTS (SELECT 1 FROM notes n WHERE n.subject_id = s.id) OR EXISTS (SELECT 1 FROM class_notes n WHERE n.subject_id = s.id))
        AND EXISTS (SELECT 1 FROM papers p WHERE p.subject_id = s.id AND p.number = ANY($1))
      ORDER BY s.id`,
    [req.papers],
  );
  if (!subjects.rowCount) return res.json({ subjects: [] });
  const ids = subjects.rows.map((s) => s.id);
  const notes = await query(
    `SELECT n.subject_id, n.chapter, n.code, n.title, n.summary, n.updated_at,
            (SELECT count(*)::int FROM class_notes cn WHERE cn.subject_id = n.subject_id AND cn.chapter = n.chapter) AS shared,
            (SELECT p.number FROM papers p JOIN questions q ON q.paper = p.number AND q.chapter = n.chapter
              WHERE p.subject_id = n.subject_id AND p.number = ANY($2) GROUP BY p.number ORDER BY p.number LIMIT 1) AS practise_paper
       FROM ${TOPICS} n WHERE n.subject_id = ANY($1) ORDER BY n.subject_id, n.chapter`,
    [ids, req.papers],
  );
  // Progress per topic in one query: questions in the subject's visible papers, and how many this student tried.
  const progress = await query(
    `SELECT p.subject_id, q.chapter, count(q.id)::int AS questions, count(la.id)::int AS attempted
       FROM papers p
       JOIN questions q ON q.paper = p.number
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $1
      WHERE p.subject_id = ANY($2) AND p.number = ANY($3)
      GROUP BY p.subject_id, q.chapter`,
    [req.userId, ids, req.papers],
  );
  const stat = new Map(progress.rows.map((r) => [`${r.subject_id}:${r.chapter}`, r]));
  res.json({
    subjects: subjects.rows.map((s) => ({
      ...s,
      notes: notes.rows.filter((n) => n.subject_id === s.id).map(({ subject_id, ...n }) => ({
        ...n,
        questions: stat.get(`${s.id}:${n.chapter}`)?.questions || 0,
        attempted: stat.get(`${s.id}:${n.chapter}`)?.attempted || 0,
      })),
    })),
  });
}));

// Search the text of the notes the account can see: { q } → matching notes with a snippet around the match.
router.get('/search', wrap(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  if (q.length < 2) return res.json({ results: [] });
  const { rows } = await query(
    `SELECT n.subject_id, n.chapter, n.code, n.title, s.name AS subject_name,
            CASE WHEN strpos(lower(n.body), lower($1)) > 0
                 THEN substr(n.body, greatest(1, strpos(lower(n.body), lower($1)) - 70), 190) ELSE n.summary END AS snippet
       FROM (SELECT subject_id, chapter, code, title, summary, body FROM notes
             UNION ALL SELECT subject_id, chapter, '', title, '', body FROM class_notes) n JOIN subjects s ON s.id = n.subject_id
      WHERE strpos(lower(n.title || ' ' || n.body), lower($1)) > 0
        AND EXISTS (SELECT 1 FROM papers p WHERE p.subject_id = n.subject_id AND p.number = ANY($2))
      ORDER BY (strpos(lower(n.title), lower($1)) > 0) DESC, n.subject_id, n.chapter
      LIMIT 15`,
    [q, req.papers],
  );
  res.json({ results: rows.map((r) => ({ ...r, snippet: r.snippet.replace(/[#*|`>]/g, ' ').replace(/\s+/g, ' ').trim() })) });
}));

// One note, with the previous and next note of the subject and the student's progress on the topic.
router.get('/:subject/:chapter', wrap(async (req, res) => {
  const subjectId = intParam(req.params.subject);
  const chapter = intParam(req.params.chapter);
  if (subjectId === null || chapter === null) return res.status(400).json({ error: 'That note is not valid.' });
  const { rows } = await query(
    `SELECT n.*, s.code AS subject_code, s.name AS subject_name
       FROM ${TOPICS} n JOIN subjects s ON s.id = n.subject_id
      WHERE n.subject_id = $1 AND n.chapter = $2
        AND EXISTS (SELECT 1 FROM papers p WHERE p.subject_id = n.subject_id AND p.number = ANY($3))`,
    [subjectId, chapter, req.papers],
  );
  const note = rows[0];
  if (!note) return res.status(404).json({ error: 'Note not found.' });
  const around = await query(
    `SELECT chapter, code, title FROM notes WHERE subject_id = $1 AND chapter IN (
       (SELECT max(chapter) FROM notes WHERE subject_id = $1 AND chapter < $2),
       (SELECT min(chapter) FROM notes WHERE subject_id = $1 AND chapter > $2))
      ORDER BY chapter`,
    [subjectId, chapter],
  );
  const practise = await query(
    `SELECT p.number AS paper, p.label, count(q.id)::int AS questions, count(la.id)::int AS attempted,
            coalesce(sum(la.awarded), 0)::int AS earned, coalesce(sum(la.marks), 0)::int AS available
       FROM papers p
       JOIN questions q ON q.paper = p.number AND q.chapter = $2
       LEFT JOIN first_attempts la ON la.question_id = q.id AND la.user_id = $4
      WHERE p.subject_id = $1 AND p.number = ANY($3)
      GROUP BY p.number, p.label ORDER BY p.number`,
    [subjectId, chapter, req.papers, req.userId],
  );
  // Notes that students and teachers shared on this topic, approved by a teacher.
  const shared = await query(
    `SELECT cn.id, cn.upload_id, cn.title, cn.body, cn.drawings, cn.pages, w.name AS writer, w.role <> 'student' AS by_teacher, u.decided_at AS at
       FROM class_notes cn JOIN note_uploads u ON u.id = cn.upload_id JOIN users w ON w.id = u.user_id
      WHERE cn.subject_id = $1 AND cn.chapter = $2 ORDER BY (w.role <> 'student') DESC, cn.id`, [subjectId, chapter]);
  res.json({
    note,
    shared: shared.rows,
    prev: around.rows.find((r) => r.chapter < chapter) || null,
    next: around.rows.find((r) => r.chapter > chapter) || null,
    practise: practise.rows,
    can_edit: req.role !== 'student' && Boolean(note.updated_at),
    teacher: req.role !== 'student',
  });
}));

// Teachers and admins correct or extend a note on the site. The seed script then keeps their version.
router.put('/:subject/:chapter', requireTeacher, wrap(async (req, res) => {
  const subjectId = intParam(req.params.subject);
  const chapter = intParam(req.params.chapter);
  if (subjectId === null || chapter === null) return res.status(400).json({ error: 'That note is not valid.' });
  const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : null);
  const title = text(req.body.title, LIMITS.title);
  const summary = text(req.body.summary, LIMITS.summary);
  const body = text(req.body.body, LIMITS.body);
  if (!title) return res.status(400).json({ error: 'The note needs a title.' });
  if (body === null) return res.status(400).json({ error: 'The note needs some text.' });
  const { rows } = await query(
    `UPDATE notes n SET title = $3, summary = coalesce($4, n.summary), body = $5, updated_by = $6, updated_at = now()
      WHERE n.subject_id = $1 AND n.chapter = $2
        AND EXISTS (SELECT 1 FROM papers p WHERE p.subject_id = n.subject_id AND p.number = ANY($7))
      RETURNING n.subject_id, n.chapter, n.code, n.title, n.summary, n.body, n.updated_at`,
    [subjectId, chapter, title, summary, body, req.userId, req.papers],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Note not found.' });
  res.json({ note: rows[0] });
}));

export default router;
