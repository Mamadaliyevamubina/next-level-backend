import { Router } from 'express';
import { query } from '../db.js';
import { isStaff, requireAuth, requireTeacher, wrap } from '../auth.js';
import { settleExpired } from '../mock.js';
import { assignments } from '../stats.js';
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
      WHERE l.user_id = s.id AND p.subject_id = ss.subject_id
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

// ?name=10A&subject=3
router.get('/class', wrap(async (req, res) => {
  const subject = Number(req.query.subject);
  const { rows } = await query(
    `SELECT * FROM (${ROWS}) r WHERE lower(class_name) = lower($3) AND subject_id = $4 ORDER BY name`,
    [isStaff(req.role), req.userId, String(req.query.name || ''), Number.isInteger(subject) && subject > 0 && subject < 1e9 ? subject : 0],
  );
  if (!rows.length) return res.status(404).json({ error: 'This class has no students yet, or it is not one of yours.' });
  res.json({ class_name: rows[0].class_name, subject_name: rows[0].subject_name, students: rows.map(({ class_name, subject_id, subject_name, ...s }) => s) });
}));

// The assignments of one student. A teacher sees the ones they set themselves.
router.get('/students/:id', wrap(async (req, res) => {
  const student = /^\d{1,9}$/.test(req.params.id) && await findStudent(req, Number(req.params.id));
  if (!student) return res.status(404).json({ error: 'Student not found.' });
  await settleExpired();
  res.json({
    student: { id: student.id, name: student.name, class_name: student.class_name },
    assignments: await assignments(student.id, isStaff(req.role) ? null : req.userId, { id: req.userId, staff: isStaff(req.role) }),
  });
}));

export default router;
