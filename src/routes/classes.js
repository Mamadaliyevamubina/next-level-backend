import { Router } from 'express';
import { pool, query } from '../db.js';
import { isStaff, requireAuth, requireTeacher, wrap } from '../auth.js';
import { PLACES_TAKEN_SQL, inTransaction, levelForGrade } from '../users.js';

// The classes list. Everyone logged in can read it (sign-up reads it from /api/auth/options).
// Teachers add classes and manage the ones they look after; admins and super admins manage every class.
const router = Router();
router.use(requireAuth);

// A subject class counts the students who joined it; an older class counts students by class name.
export const CLASSES_SQL = `
  SELECT c.id, c.name, c.grade, c.teacher_id, t.name AS teacher_name, c.subject_id, sub.name AS subject_name, c.capacity,
         CASE WHEN c.subject_id IS NULL
              THEN (SELECT count(*)::int FROM users s WHERE s.role = 'student' AND lower(s.class_name) = lower(c.name))
              ELSE ${PLACES_TAKEN_SQL('c.id')} END AS students
    FROM classes c LEFT JOIN users t ON t.id = c.teacher_id LEFT JOIN subjects sub ON sub.id = c.subject_id
   ORDER BY c.grade NULLS LAST, c.name`;

router.get('/', wrap(async (req, res) => {
  const { rows } = await query(CLASSES_SQL);
  res.json({ classes: rows.map((c) => ({ ...c, can_manage: isStaff(req.role) || c.teacher_id === req.userId })) });
}));

// { name, subject_id, capacity, grade?, teacher_id? }. A teacher's new class is theirs; admins can give it to any teacher.
function readClass(body, current = {}) {
  const name = body.name === undefined ? current.name : String(body.name).trim();
  const rawGrade = body.grade === undefined ? current.grade : body.grade;
  const grade = rawGrade === undefined || rawGrade === null || rawGrade === '' ? null : Number(rawGrade);
  if (!name) return { error: 'Enter the class name, e.g. 9A.' };
  if (name.length > 40) return { error: 'Class name must be at most 40 characters.' };
  if (grade !== null && ![9, 10, 11, 12].includes(grade)) return { error: 'Grade must be 9, 10, 11 or 12, or left empty.' };
  const whole = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const subjectId = whole(body.subject_id === undefined ? current.subject_id : body.subject_id);
  const capacity = whole(body.capacity === undefined ? current.capacity : body.capacity);
  // Older classes may stay without them; a new class needs both.
  if (!current.id && !subjectId) return { error: 'Choose the subject of this class.' };
  if ((!current.id || current.capacity) && capacity === null) return { error: 'Enter the number of students in this class.' };
  if (capacity !== null && !(Number.isInteger(capacity) && capacity >= 1 && capacity <= 100)) {
    return { error: 'The number of students must be from 1 to 100.' };
  }
  return { name, grade, subjectId, capacity };
}

// The subject must exist, fit the grade, and be one the class's teacher teaches.
async function subjectProblem(c, teacherId) {
  if (!c.subjectId) return null;
  const { rows: [subject] } = await query(
    `SELECT s.level, EXISTS (SELECT 1 FROM teacher_subjects ts WHERE ts.subject_id = s.id AND ts.teacher_id = $2) AS taught
       FROM subjects s WHERE s.id = $1`,
    [c.subjectId, teacherId],
  );
  if (!subject) return 'That subject does not exist.';
  if (c.grade && subject.level !== levelForGrade(c.grade)) return 'That subject is not taught in this grade.';
  if (teacherId && !subject.taught) return 'The teacher of this class does not teach that subject.';
  return null;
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

async function nameTaken(name, subjectId, exceptId = 0) {
  const { rowCount } = await query(
    'SELECT 1 FROM classes WHERE lower(name) = lower($1) AND id <> $2 AND coalesce(subject_id, 0) = $3',
    [name, exceptId, subjectId || 0],
  );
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
  const problem = await subjectProblem(c, teacher.id);
  if (problem) return res.status(400).json({ error: problem });
  if (await nameTaken(c.name, c.subjectId)) return res.status(409).json({ error: `There is already a class called ${c.name}.` });
  const { rows } = await query(
    'INSERT INTO classes (name, grade, teacher_id, subject_id, capacity) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [c.name, c.grade, teacher.id, c.subjectId, c.capacity],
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
  const problem = await subjectProblem(c, teacher.id);
  if (problem) return res.status(400).json({ error: problem });
  const { rows: [{ n }] } = await query(`SELECT ${PLACES_TAKEN_SQL('$1')} AS n`, [current.id]);
  if (n && c.subjectId !== current.subject_id) return res.status(409).json({ error: 'Students have joined this class, so its subject cannot change.' });
  if (c.capacity !== null && n > c.capacity) return res.status(409).json({ error: `${n} students are already in this class.` });
  if (await nameTaken(c.name, c.subjectId, current.id)) return res.status(409).json({ error: `There is already a class called ${c.name}.` });
  await inTransaction(pool, async (client) => {
    await client.query(
      'UPDATE classes SET name = $2, grade = $3, teacher_id = $4, subject_id = $5, capacity = $6 WHERE id = $1',
      [current.id, c.name, c.grade, teacher.id, c.subjectId, c.capacity],
    );
    await client.query('UPDATE student_subjects SET teacher_id = $2 WHERE class_id = $1', [current.id, teacher.id]);
    // Another subject's class of the same name is left alone.
    await client.query(
      `UPDATE users SET class_name = $2 WHERE role = 'student' AND lower(class_name) = lower($1)
          AND ($3::boolean OR id IN (SELECT student_id FROM student_subjects WHERE class_id = $4))`,
      [current.name, c.name, !current.subject_id, current.id],
    );
  });
  res.json({ ok: true });
}));

// Only an empty class can be removed: move its students to another class first.
router.delete('/:id', requireTeacher, wrap(async (req, res) => {
  const current = await loadManaged(req, res);
  if (!current) return;
  const { rows } = await query(
    `SELECT count(*)::int AS n FROM users u WHERE u.role = 'student'
        AND CASE WHEN $3::boolean THEN lower(u.class_name) = lower($1)
                 ELSE EXISTS (SELECT 1 FROM student_subjects x WHERE x.student_id = u.id AND x.class_id = $2) END`,
    [current.name, current.id, !current.subject_id],
  );
  if (rows[0].n) {
    return res.status(409).json({ error: `${current.name} still has ${rows[0].n} student${rows[0].n === 1 ? '' : 's'}. Move them to another class first.` });
  }
  await query('DELETE FROM classes WHERE id = $1', [current.id]);
  res.json({ deleted: true });
}));

export default router;
