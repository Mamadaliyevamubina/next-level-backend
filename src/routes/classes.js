import { Router } from 'express';
import { pool, query } from '../db.js';
import { isStaff, requireAuth, requireTeacher, wrap } from '../auth.js';
import { inTransaction } from '../users.js';

// The classes list. Everyone logged in can read it (sign-up reads it from /api/auth/options).
// Teachers add classes and manage the ones they look after; admins and super admins manage every class.
const router = Router();
router.use(requireAuth);

export const CLASSES_SQL = `
  SELECT c.id, c.name, c.grade, c.teacher_id, t.name AS teacher_name,
         (SELECT count(*)::int FROM users s WHERE s.role = 'student' AND lower(s.class_name) = lower(c.name)) AS students
    FROM classes c LEFT JOIN users t ON t.id = c.teacher_id
   ORDER BY c.grade NULLS LAST, c.name`;

router.get('/', wrap(async (req, res) => {
  const { rows } = await query(CLASSES_SQL);
  res.json({ classes: rows.map((c) => ({ ...c, can_manage: isStaff(req.role) || c.teacher_id === req.userId })) });
}));

// { name, grade?, teacher_id? }. A teacher's new class is theirs; admins can give it to any teacher.
function readClass(body, current = {}) {
  const name = body.name === undefined ? current.name : String(body.name).trim();
  const rawGrade = body.grade === undefined ? current.grade : body.grade;
  const grade = rawGrade === undefined || rawGrade === null || rawGrade === '' ? null : Number(rawGrade);
  if (!name) return { error: 'Enter the class name, e.g. 9A.' };
  if (name.length > 40) return { error: 'Class name must be at most 40 characters.' };
  if (grade !== null && ![9, 10, 11, 12].includes(grade)) return { error: 'Grade must be 9, 10, 11 or 12, or left empty.' };
  return { name, grade };
}

async function teacherFor(req, value, fallback) {
  if (!isStaff(req.role) || value === undefined) return { id: fallback };
  if (value === null || value === '') return { id: null };
  const { rows } = await query(
    `SELECT id FROM users WHERE id = $1 AND role IN ('teacher', 'admin', 'super_admin') AND status = 'approved'`,
    [Number(value)],
  );
  return rows[0] ? { id: rows[0].id } : { error: 'That teacher does not exist.' };
}

async function nameTaken(name, exceptId = 0) {
  const { rowCount } = await query('SELECT 1 FROM classes WHERE lower(name) = lower($1) AND id <> $2', [name, exceptId]);
  return rowCount > 0;
}

async function loadManaged(req, res) {
  const { rows } = await query('SELECT * FROM classes WHERE id = $1', [Number(req.params.id)]);
  if (!rows[0]) {
    res.status(404).json({ error: 'Class not found.' });
    return null;
  }
  if (!isStaff(req.role) && rows[0].teacher_id !== req.userId) {
    res.status(403).json({ error: 'You can only change your own classes. Ask an admin.' });
    return null;
  }
  return rows[0];
}

router.post('/', requireTeacher, wrap(async (req, res) => {
  const c = readClass(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const teacher = await teacherFor(req, req.body.teacher_id, req.userId);
  if (teacher.error) return res.status(400).json({ error: teacher.error });
  if (await nameTaken(c.name)) return res.status(409).json({ error: `There is already a class called ${c.name}.` });
  const { rows } = await query(
    'INSERT INTO classes (name, grade, teacher_id) VALUES ($1, $2, $3) RETURNING id',
    [c.name, c.grade, teacher.id],
  );
  res.status(201).json({ id: rows[0].id });
}));

// Renaming a class renames it on its students too.
router.patch('/:id', requireTeacher, wrap(async (req, res) => {
  const current = await loadManaged(req, res);
  if (!current) return;
  const c = readClass(req.body, current);
  if (c.error) return res.status(400).json({ error: c.error });
  const teacher = await teacherFor(req, req.body.teacher_id, current.teacher_id);
  if (teacher.error) return res.status(400).json({ error: teacher.error });
  if (await nameTaken(c.name, current.id)) return res.status(409).json({ error: `There is already a class called ${c.name}.` });
  await inTransaction(pool, async (client) => {
    await client.query('UPDATE classes SET name = $2, grade = $3, teacher_id = $4 WHERE id = $1', [current.id, c.name, c.grade, teacher.id]);
    await client.query(`UPDATE users SET class_name = $2 WHERE role = 'student' AND lower(class_name) = lower($1)`, [current.name, c.name]);
  });
  res.json({ ok: true });
}));

// Only an empty class can be removed: move its students to another class first.
router.delete('/:id', requireTeacher, wrap(async (req, res) => {
  const current = await loadManaged(req, res);
  if (!current) return;
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM users WHERE role = 'student' AND lower(class_name) = lower($1)`,
    [current.name],
  );
  if (rows[0].n) {
    return res.status(409).json({ error: `${current.name} still has ${rows[0].n} student${rows[0].n === 1 ? '' : 's'}. Move them to another class first.` });
  }
  await query('DELETE FROM classes WHERE id = $1', [current.id]);
  res.json({ deleted: true });
}));

export default router;
