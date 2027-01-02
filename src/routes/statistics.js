import { Router } from 'express';
import { query } from '../db.js';
import { isStaff, requireAuth, requireTeacher, wrap } from '../auth.js';
import { settleExpired } from '../mock.js';
import { classStats, stillWrong } from '../classStats.js';
import { assignments } from '../stats.js';
import { nextSteps } from '../nextSteps.js';
import { findStudent } from './teacher.js';

// Statistics for teachers, from the whole class down to one student. The score is always the first try at a question,
// and a question counts as correct when that try got every mark. What a student wrote in an assignment comes from
// routes/teacherAssignments.js (check and mock).
const router = Router();
router.use(requireAuth, requireTeacher);

// One row for each student in each subject the teacher teaches them, with that subject's questions only. $1 = staff, $2 = teacher
const ROWS = `
  SELECT s.id, s.name, coalesce(cl.name, s.class_name, '') AS class_name, sub.id AS subject_id, sub.name AS subject_name,
         f.answered, f.correct, f.earned, f.available
    FROM student_subjects ss
    JOIN users s ON s.id = ss.student_id AND s.role = 'student' AND s.status = 'approved'
    JOIN subjects sub ON sub.id = ss.subject_id
    LEFT JOIN classes cl ON cl.id = ss.class_id
   CROSS JOIN LATERAL (
     SELECT count(*)::int AS answered, count(*) FILTER (WHERE l.awarded >= l.marks)::int AS correct,
            coalesce(sum(l.awarded), 0)::int AS earned, coalesce(sum(l.marks), 0)::int AS available
       FROM first_attempts l JOIN questions q ON q.id = l.question_id JOIN papers p ON p.number = q.paper
      WHERE l.user_id = s.id AND p.subject_id = ss.subject_id AND l.marked_by <> 'self' -- a mark they gave themselves is no result
   ) f
   WHERE $1::boolean OR ss.teacher_id = $2`;

router.get('/', wrap(async (req, res) => {
  const { rows } = await query(
    `SELECT class_name, subject_id, subject_name, count(*)::int AS students, sum(answered)::int AS answered,
            sum(correct)::int AS correct, sum(earned)::int AS earned, sum(available)::int AS available
       FROM (${ROWS}) r GROUP BY class_name, subject_id, subject_name ORDER BY class_name, subject_name`,
    [isStaff(req.role), req.userId],
  );
  res.json({ classes: rows });
}));

const subjectId = (v) => (/^\d{1,9}$/.test(String(v || '')) ? Number(v) : 0);

// ?name=10A&subject=3: everything about the class in that subject, and about each of its students.
router.get('/class', wrap(async (req, res) => {
  const subject = subjectId(req.query.subject);
  const { rows } = await query(
    `SELECT * FROM (${ROWS}) r WHERE lower(class_name) = lower($3) AND subject_id = $4 ORDER BY name`,
    [isStaff(req.role), req.userId, String(req.query.name || ''), subject],
  );
  if (!rows.length) return res.status(404).json({ error: 'This class has no students yet, or it is not one of yours.' });
  const students = rows.map(({ class_name, subject_id, subject_name, ...s }) => s);
  res.json({ class_name: rows[0].class_name, subject_id: subject, subject_name: rows[0].subject_name, ...await classStats(students, subject, { staff: isStaff(req.role), teacher: req.userId }) });
}));

// { subject, chapter, pages }: where the topic is in the class's book. An empty text takes it away.
router.put('/book', wrap(async (req, res) => {
  const [subject, chapter] = [subjectId(req.body?.subject), subjectId(req.body?.chapter)];
  const pages = String(req.body?.pages ?? '').replace(/\s+/g, ' ').trim();
  if (pages.length > 120) return res.status(400).json({ error: 'Write at most 120 letters, for example: Coursebook, pages 112 to 118.' });
  const { rowCount: known } = await query('SELECT 1 FROM chapters c JOIN papers p ON p.number = c.paper WHERE p.subject_id = $1 AND c.number = $2 LIMIT 1', [subject, chapter]);
  const { rowCount: taught } = await query(`SELECT 1 FROM (${ROWS}) r WHERE subject_id = $3 LIMIT 1`, [isStaff(req.role), req.userId, subject]);
  if (!known || !taught) return res.status(404).json({ error: 'This topic is not in one of your subjects.' });
  if (pages) {
    await query(`INSERT INTO topic_books (subject_id, chapter, pages, updated_by) VALUES ($1, $2, $3, $4)
      ON CONFLICT (subject_id, chapter) DO UPDATE SET pages = excluded.pages, updated_by = excluded.updated_by, updated_at = now()`, [subject, chapter, pages, req.userId]);
  } else await query('DELETE FROM topic_books WHERE subject_id = $1 AND chapter = $2', [subject, chapter]);
  return res.json({ pages: pages || null });
}));

// The assignments of one student. A teacher sees the ones they set themselves. With ?subject= also the questions of that
// subject the student still has wrong.
router.get('/students/:id', wrap(async (req, res) => {
  const student = /^\d{1,9}$/.test(req.params.id) && await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  await settleExpired();
  const subject = subjectId(req.query.subject);
  // Only a subject that this teacher teaches them.
  const taught = subject && (await query(`SELECT 1 FROM (${ROWS}) r WHERE id = $3 AND subject_id = $4`, [isStaff(req.role), req.userId, student.id, subject])).rows.length > 0;
  res.json({
    wrong: taught ? await stillWrong(student.id, subject) : [],
    next: taught ? await nextSteps(student.id, subject) : null,
    student: { id: student.id, name: student.name, class_name: student.class_name },
    assignments: await assignments(student.id, isStaff(req.role) ? null : req.userId, { id: req.userId, staff: isStaff(req.role) }),
  });
}));

export default router;
