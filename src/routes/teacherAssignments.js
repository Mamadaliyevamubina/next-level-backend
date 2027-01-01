import { Router } from 'express';
import { inTransaction, query } from '../db.js';
import { isStaff, requireAuth, requireTeacher, wrap } from '../auth.js';
import { visiblePapers } from '../scope.js';
import { PREVIEW } from '../stats.js';
import { scope } from './teacher.js';
import { MARKING_COLUMNS } from '../ai.js';
import { COMPLETED, FINISHED } from '../finished.js';
import { IS_THEIR_TEACHER, UNDECIDED } from '../left.js';
import { deadlineOf, fillBlankAnswers, queueSuggestions, settleExpired, suggestMarks } from '../mock.js';

// Teachers create assignments (quizzes) for their own students and follow the results.
// Admins and super admins can see and manage every teacher's assignments.
const router = Router();
router.use(requireAuth, requireTeacher);

const MAX_QUESTIONS = 100;

// The assignment if this account may manage it, otherwise null.
async function findAssignment(req, id) {
  const { rows } = await query(
    `SELECT a.*, t.name AS teacher_name FROM assignments a JOIN users t ON t.id = a.teacher_id
      WHERE a.id = $1 AND ($2::boolean OR a.teacher_id = $3)`,
    [id, isStaff(req.role), req.userId],
  );
  return rows[0] || null;
}

// { kind: 'practice' | 'mock', time_limit_min } → checked values, or { error }.
function parseKind(body, current = {}) {
  const kind = body.kind === undefined ? (current.kind || 'practice') : String(body.kind);
  if (!['practice', 'mock'].includes(kind)) return { error: 'Choose practice or mock exam.' };
  const raw = body.time_limit_min === undefined ? current.time_limit_min : body.time_limit_min;
  if (kind === 'practice' && (raw === undefined || raw === null || raw === '')) return { kind, minutes: null }; // no timer
  const minutes = Number(raw);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 300) return { error: `${kind === 'mock' ? 'A mock exam needs a' : 'The'} time limit ${kind === 'mock' ? '' : 'must be '}between 5 and 300 minutes.` };
  return { kind, minutes };
}

function parseDue(value) {
  if (value === undefined) return { ok: true, skip: true };
  if (value === null || value === '') return { ok: true, value: null };
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? { ok: false } : { ok: true, value: date };
}

// Keeps only the questions this account can see, in the order given.
async function checkQuestions(req, ids) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
  if (!wanted.length) return { error: 'Pick at least one question.' };
  if (wanted.length > MAX_QUESTIONS) return { error: `An assignment can have at most ${MAX_QUESTIONS} questions.` };
  const papers = await visiblePapers(req.userId, req.role);
  // Also the questions this teacher made from their own files.
  const { rows } = await query(
    `SELECT q.id FROM questions q
      WHERE q.id = ANY($1) AND (q.paper = ANY($2) OR EXISTS (
        SELECT 1 FROM uploads u WHERE q.exam_code = 'up-' || u.id AND ($3::boolean OR u.teacher_id = $4)))`,
    [wanted, papers, isStaff(req.role), req.userId],
  );
  const found = new Set(rows.map((r) => r.id));
  const missing = wanted.filter((id) => !found.has(id));
  if (missing.length) return { error: `These questions were not found or are not in your subjects: ${missing.slice(0, 5).join(', ')}` };
  return { ids: wanted };
}

// Student ids (given directly, or every approved student in the given classes) that this account teaches.
async function checkStudents(req, studentIds, classNames) {
  const ids = [...new Set((Array.isArray(studentIds) ? studentIds : []).map(Number).filter(Number.isInteger))];
  const classes = [...new Set((Array.isArray(classNames) ? classNames : []).map((c) => String(c).trim()).filter(Boolean))];
  if (!ids.length && !classes.length) return { ids: [] };
  const { sql, params } = scope(req);
  const n = params.length;
  const { rows } = await query(
    `SELECT s.id FROM users s
      WHERE ${sql} AND s.status = 'approved' AND (s.id = ANY($${n + 1}) OR s.class_name = ANY($${n + 2})
         OR EXISTS (SELECT 1 FROM student_subjects x JOIN classes c ON c.id = x.class_id
                     WHERE x.student_id = s.id AND c.name = ANY($${n + 2})))`,
    [...params, ids, classes],
  );
  const found = new Set(rows.map((r) => r.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) return { error: `You can only assign work to your own approved students (not found: ${missing.join(', ')}).` };
  return { ids: [...found] };
}

async function setQuestions(client, assignmentId, ids) {
  await client.query('DELETE FROM assignment_questions WHERE assignment_id = $1', [assignmentId]);
  await client.query(
    `INSERT INTO assignment_questions (assignment_id, question_id, position)
     SELECT $1, q, ord::int FROM unnest($2::text[]) WITH ORDINALITY AS t(q, ord)`,
    [assignmentId, ids],
  );
}

async function addStudents(client, assignmentId, ids) {
  if (!ids.length) return;
  await client.query(
    `INSERT INTO assignment_students (assignment_id, student_id)
     SELECT $1, unnest($2::int[]) ON CONFLICT DO NOTHING`,
    [assignmentId, ids],
  );
}

// Every assignment with how many students have started and handed it in.
router.get('/', wrap(async (req, res) => {
  await settleExpired();
  const { rows } = await query(
    `SELECT a.id, a.title, a.instructions, a.due_at, a.created_at, a.teacher_id, t.name AS teacher_name,
            (SELECT count(*)::int FROM assignment_questions WHERE assignment_id = a.id) AS questions,
            (SELECT coalesce(sum(q.marks), 0)::int FROM assignment_questions aq JOIN questions q ON q.id = aq.question_id
              WHERE aq.assignment_id = a.id) AS marks,
            (SELECT count(*)::int FROM assignment_students WHERE assignment_id = a.id) AS students,
            (SELECT count(*)::int FROM assignment_students WHERE assignment_id = a.id AND submitted_at IS NOT NULL) AS submitted,
            (SELECT count(DISTINCT user_id)::int FROM attempts WHERE assignment_id = a.id) AS started,
            (SELECT count(*)::int FROM assignment_students ast WHERE ast.assignment_id = a.id AND NOT ${FINISHED}) AS unfinished,
            a.kind, a.time_limit_min, a.results_released_at
       FROM assignments a JOIN users t ON t.id = a.teacher_id
      WHERE $1::boolean OR a.teacher_id = $2
      ORDER BY a.created_at DESC, a.id DESC`,
    [isStaff(req.role), req.userId],
  );
  res.json({ assignments: rows });
}));

// Create an assignment: { title, instructions?, due_at?, kind?, time_limit_min?, question_ids: [...], student_ids?: [...], class_names?: [...] }
router.post('/', wrap(async (req, res) => {
  const title = String(req.body.title || '').trim();
  if (!title) return res.status(400).json({ error: 'Give the assignment a title.' });
  const due = parseDue(req.body.due_at);
  if (!due.ok) return res.status(400).json({ error: 'Due date is not a valid date.' });
  const questions = await checkQuestions(req, req.body.question_ids);
  if (questions.error) return res.status(400).json({ error: questions.error });
  const students = await checkStudents(req, req.body.student_ids, req.body.class_names);
  if (students.error) return res.status(400).json({ error: students.error });
  const kind = parseKind(req.body);
  if (kind.error) return res.status(400).json({ error: kind.error });

  const id = await inTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO assignments (teacher_id, title, instructions, due_at, kind, time_limit_min)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [req.userId, title, String(req.body.instructions || '').trim(), due.skip ? null : due.value, kind.kind, kind.minutes],
    );
    await setQuestions(client, rows[0].id, questions.ids);
    await addStudents(client, rows[0].id, students.ids);
    return rows[0].id;
  });
  res.status(201).json({ id, assigned: students.ids.length });
}));

// One assignment: its questions and every student's score on it.
router.get('/:id', wrap(async (req, res) => {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });
  if (assignment.time_limit_min) await settleExpired(assignment.id);
  const questions = await query(
    `SELECT q.id, q.paper, p.label AS paper_label, p.hidden AS own, q.exam_code, q.label, q.marks, q.chapter, q.subtopic, e.label AS exam_label,
            ${PREVIEW} AS preview, aq.position
       FROM assignment_questions aq
       JOIN questions q ON q.id = aq.question_id
       JOIN papers p ON p.number = q.paper
       LEFT JOIN exam_papers e ON e.code = q.exam_code
      WHERE aq.assignment_id = $1 ORDER BY aq.position`,
    [assignment.id],
  );
  const students = await query(
    `SELECT s.id, s.name, s.username, s.class_name, ast.assigned_at, ast.submitted_at, ast.started_at, ast.disqualified_at, ast.left_count, ast.copy_count, ast.left_at, ${UNDECIDED} AS left_waiting,
            mk.mock_answered, mk.mock_marked, mk.mock_total, mk.mock_ai_pending,
            coalesce(r.answered, 0) AS answered, coalesce(r.checked, 0) AS checked, coalesce(r.waiting, 0) AS waiting, coalesce(r.earned, 0) AS earned, r.last_attempt,
            coalesce(r.results, '[]') AS results, ${COMPLETED} AS completed, ${FINISHED} AS finished
       FROM assignment_students ast
       JOIN assignments a ON a.id = ast.assignment_id
       JOIN users s ON s.id = ast.student_id
       LEFT JOIN LATERAL (
         SELECT count(*)::int AS answered, count(l.checked_at)::int AS checked, count(*) FILTER (WHERE l.marked_by = 'waiting')::int AS waiting, sum(l.awarded)::int AS earned, max(l.created_at) AS last_attempt,
                json_agg(json_build_object('question_id', l.question_id, 'awarded', CASE WHEN l.marked_by <> 'waiting' THEN l.awarded END, 'marks', l.marks, 'marked_by', l.marked_by)) AS results
           FROM first_assignment_attempts l
          WHERE l.assignment_id = ast.assignment_id AND l.user_id = s.id
       ) r ON true
       LEFT JOIN LATERAL (
         SELECT count(*) FILTER (WHERE m.answer <> '')::int AS mock_answered,
                count(*) FILTER (WHERE m.mark IS NOT NULL)::int AS mock_marked,
                sum(coalesce(m.mark, m.ai_mark))::int AS mock_total,
                count(*) FILTER (WHERE m.ai_mark IS NULL AND m.ai_error IS NULL AND m.answer <> '')::int AS mock_ai_pending
           FROM mock_answers m WHERE m.assignment_id = ast.assignment_id AND m.student_id = s.id
       ) mk ON true
      WHERE ast.assignment_id = $1
      ORDER BY s.class_name, s.name`,
    [assignment.id],
  );
  const marks = questions.rows.reduce((t, q) => t + q.marks, 0);
  res.json({ assignment: { ...assignment, marks }, questions: questions.rows, students: students.rows });
}));

// Change details, replace the questions, or add/remove students.
// { title?, instructions?, due_at?, question_ids?, add_student_ids?, add_class_names?, remove_student_ids? }
router.patch('/:id', wrap(async (req, res) => {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });

  const title = req.body.title === undefined ? assignment.title : String(req.body.title).trim();
  if (!title) return res.status(400).json({ error: 'Title cannot be empty.' });
  const instructions = req.body.instructions === undefined ? assignment.instructions : String(req.body.instructions).trim();
  const kind = parseKind(req.body, assignment);
  if (kind.error) return res.status(400).json({ error: kind.error });
  const due = parseDue(req.body.due_at);
  if (!due.ok) return res.status(400).json({ error: 'Due date is not a valid date.' });

  let questions = null;
  if (req.body.question_ids !== undefined) {
    questions = await checkQuestions(req, req.body.question_ids);
    if (questions.error) return res.status(400).json({ error: questions.error });
  }
  const students = await checkStudents(req, req.body.add_student_ids, req.body.add_class_names);
  if (students.error) return res.status(400).json({ error: students.error });
  const remove = (Array.isArray(req.body.remove_student_ids) ? req.body.remove_student_ids : []).map(Number).filter(Number.isInteger);

  await inTransaction(async (client) => {
    await client.query(
      'UPDATE assignments SET title = $2, instructions = $3, due_at = $4, kind = $5, time_limit_min = $6 WHERE id = $1',
      [assignment.id, title, instructions, due.skip ? assignment.due_at : due.value, kind.kind, kind.minutes],
    );
    if (questions) await setQuestions(client, assignment.id, questions.ids);
    await addStudents(client, assignment.id, students.ids);
    if (remove.length) {
      await client.query('DELETE FROM assignment_students WHERE assignment_id = $1 AND student_id = ANY($2)', [assignment.id, remove]);
    }
  });
  res.json({ id: assignment.id });
}));

// Hand a submitted assignment back so the student can keep working on it.
router.post('/:id/students/:studentId/reopen', wrap(async (req, res) => {
  const assignment = await findLeft(req, res);
  if (!assignment) return;
  await query(
    // Reopened work with a time limit starts again with a fresh clock; the answers so far are kept.
    `UPDATE assignment_students SET submitted_at = NULL, started_at = NULL, disqualified_at = NULL,
            left_count = 0, copy_count = 0, left_at = NULL, left_decided_at = NULL
      WHERE assignment_id = $1 AND student_id = $2`,
    [assignment.id, assignment.student_id],
  );
  res.json({ reopened: true });
}));

// A student left the page during timed work: what happened, for the teacher who decides. The student's own teacher of the
// subject may do this too, also when somebody else set the work.
async function findLeft(req, res) {
  const { rows } = await query(
    `SELECT a.id, a.title, a.kind, a.time_limit_min, a.results_released_at, t.name AS set_by, (a.teacher_id = $3 OR $4::boolean) AS can_open,
            s.id AS student_id, s.name AS student, s.class_name, ast.started_at, ast.submitted_at, ast.disqualified_at,
            ast.left_count, ast.copy_count, ast.left_at, ast.left_decided_at, ${UNDECIDED} AS waiting,
            (SELECT count(*)::int FROM assignment_questions WHERE assignment_id = a.id) AS questions,
            CASE WHEN a.kind = 'mock'
                 THEN (SELECT count(*)::int FROM mock_answers m WHERE m.assignment_id = a.id AND m.student_id = s.id AND m.answer <> '')
                 ELSE (SELECT count(*)::int FROM first_assignment_attempts l WHERE l.assignment_id = a.id AND l.user_id = s.id) END AS answered
       FROM assignment_students ast
       JOIN assignments a ON a.id = ast.assignment_id JOIN users t ON t.id = a.teacher_id JOIN users s ON s.id = ast.student_id
      WHERE ast.assignment_id = $1 AND ast.student_id = $2 AND ($4::boolean OR ${IS_THEIR_TEACHER('$3')})`,
    [Number(req.params.id) || 0, Number(req.params.studentId) || 0, req.userId, isStaff(req.role)],
  );
  if (!rows[0]) { res.status(404).json({ error: 'Assignment not found.' }); return null; }
  return rows[0];
}

router.get('/:id/students/:studentId/left', wrap(async (req, res) => {
  const found = await findLeft(req, res);
  if (found) res.json({ ...found, deadline: found.started_at && !found.submitted_at ? deadlineOf(found) : null });
}));

// "Let them go on": nothing changes for the student.
router.post('/:id/students/:studentId/allow', wrap(async (req, res) => {
  const found = await findLeft(req, res);
  if (!found) return;
  await query('UPDATE assignment_students SET left_decided_at = now() WHERE assignment_id = $1 AND student_id = $2', [found.id, found.student_id]);
  res.json({ allowed: true });
}));

// The teacher stops a student's timed work, for example because they kept leaving the page. The answers so far are kept,
// and giving it back undoes it. Nothing stops a student by itself.
router.post('/:id/students/:studentId/disqualify', wrap(async (req, res) => {
  const found = await findLeft(req, res);
  if (!found) return;
  if (!found.time_limit_min) return res.status(400).json({ error: 'Only work with a timer can be stopped this way.' });
  const { rowCount } = await query(
    `UPDATE assignment_students SET submitted_at = coalesce(submitted_at, now()), disqualified_at = now(), left_decided_at = now()
      WHERE assignment_id = $1 AND student_id = $2 AND started_at IS NOT NULL`,
    [found.id, found.student_id],
  );
  if (!rowCount) return res.status(409).json({ error: 'That student has not started this work.' });
  if (found.kind === 'mock' && !found.submitted_at) { // as when the student hands it in
    await fillBlankAnswers(found.id, found.student_id);
    queueSuggestions(found.id, found.student_id);
  }
  res.json({ disqualified: true });
}));

// Deletes the assignment. The students' answers stay in their practice history.
router.delete('/:id', wrap(async (req, res) => {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });
  await query('DELETE FROM assignments WHERE id = $1', [assignment.id]);
  res.json({ deleted: true });
}));

// ---- Homework: the teacher checks the answers ----
// A student's score is their first try, so that is the answer the teacher sees and marks. The student sees the
// teacher's mark and comment as soon as it is saved.

// One student's homework: every question with its mark scheme, their first answer, and the mark so far.
router.get('/:id/students/:studentId/check', wrap(async (req, res) => {
  const found = await findStudent(req, res, 'practice');
  if (!found) return;
  const { rows } = await query(
    `SELECT ${MARKING_COLUMNS}, p.label AS paper_label, aq.position,
            l.id AS attempt_id, l.answer, l.ticked, CASE WHEN l.marked_by <> 'waiting' THEN l.awarded END AS awarded, l.marked_by, l.ai_feedback, l.teacher_comment, l.checked_at,
            l.first_mark, l.first_marked_by, l.created_at AS answered_at
       FROM assignment_questions aq
       JOIN questions q ON q.id = aq.question_id
       JOIN papers p ON p.number = q.paper
       LEFT JOIN subjects sub ON sub.id = p.subject_id
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN first_assignment_attempts l ON l.assignment_id = aq.assignment_id AND l.question_id = q.id AND l.user_id = $2
      WHERE aq.assignment_id = $1
      ORDER BY aq.position`,
    [found.assignment.id, found.student.id],
  );
  res.json({ ...found, questions: rows });
}));

// Saves the teacher's mark on an attempt. The mark it had before is kept once, so the teacher can always see it.
const CHECKED = `first_mark = CASE WHEN checked_at IS NULL THEN awarded ELSE first_mark END,
       first_marked_by = CASE WHEN checked_at IS NULL THEN marked_by ELSE first_marked_by END,
       marked_by = 'teacher', checked_at = now(), feedback_seen_at = coalesce(feedback_seen_at, now())`;

// A teacher who starts to check has answered the question whether they will.
const nowChecking = (id) => query("UPDATE assignments SET review = 'teacher' WHERE id = $1 AND review IS NULL", [id]);

// "Will you check it?": { by: 'teacher' } or { by: 'ai' } when the AI's marks are enough. For the whole assignment.
router.put('/:id/review', wrap(async (req, res) => {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });
  if (assignment.kind === 'mock') return res.status(400).json({ error: 'You always mark a mock exam yourself.' });
  if (!['teacher', 'ai'].includes(req.body.by)) return res.status(400).json({ error: 'Choose who checks the work.' });
  await query('UPDATE assignments SET review = $2 WHERE id = $1', [assignment.id, req.body.by]);
  res.json({ review: req.body.by });
}));

// The teacher's mark for one homework answer: { mark, ticked?, comment? }
router.put('/:id/students/:studentId/check/:questionId', wrap(async (req, res) => {
  const found = await findStudent(req, res, 'practice');
  if (!found) return;
  const { rows: [answer] } = await query(
    `SELECT l.id, q.marks, q.criteria
       FROM assignment_questions aq
       JOIN questions q ON q.id = aq.question_id
       LEFT JOIN first_assignment_attempts l ON l.assignment_id = aq.assignment_id AND l.question_id = q.id AND l.user_id = $2
      WHERE aq.assignment_id = $1 AND q.id = $3`,
    [found.assignment.id, found.student.id, req.params.questionId],
  );
  if (!answer) return res.status(404).json({ error: 'That question is not part of this assignment.' });
  if (!answer.id) return res.status(409).json({ error: 'The student has not answered this question.' });
  const { error, mark, ticked, comment } = readMark(req.body, answer.marks, answer.criteria);
  if (error) return res.status(400).json({ error });
  await query(`UPDATE attempts SET ${CHECKED}, awarded = $2, ticked = $3, teacher_comment = $4 WHERE id = $1`, [answer.id, mark, ticked, comment]);
  await nowChecking(found.assignment.id);
  res.json({ saved: true });
}));

// Agree with the marks of every answer the teacher has not checked yet. Answers that have no mark stay waiting.
router.post('/:id/students/:studentId/check-all', wrap(async (req, res) => {
  const found = await findStudent(req, res, 'practice');
  if (!found) return;
  const { rowCount } = await query(
    `UPDATE attempts SET ${CHECKED} WHERE checked_at IS NULL AND marked_by <> 'waiting' AND id IN (
       SELECT l.id FROM first_assignment_attempts l
         JOIN assignment_questions aq ON aq.assignment_id = l.assignment_id AND aq.question_id = l.question_id
        WHERE l.assignment_id = $1 AND l.user_id = $2)`,
    [found.assignment.id, found.student.id],
  );
  await nowChecking(found.assignment.id);
  res.json({ checked: rowCount });
}));

// ---- Mock exams: marking and releasing results ----

const findMockStudent = async (req, res) => findStudent(req, res, 'mock');

// The assignment and one of its students, or null once the error is sent. kind: 'mock', 'practice', or any when left out.
async function findStudent(req, res, kind) {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment) { res.status(404).json({ error: 'Assignment not found.' }); return null; }
  if (kind && assignment.kind !== kind) {
    res.status(400).json({ error: kind === 'mock' ? 'This assignment is not a mock exam.' : 'This is a mock exam: mark it on its own page.' });
    return null;
  }
  if (assignment.time_limit_min) await settleExpired(assignment.id);
  const { rows } = await query(
    `SELECT s.id, s.name, s.username, s.class_name, ast.started_at, ast.submitted_at, ast.disqualified_at, ast.teacher_comment
       FROM assignment_students ast JOIN users s ON s.id = ast.student_id
      WHERE ast.assignment_id = $1 AND ast.student_id = $2`,
    [assignment.id, Number(req.params.studentId)],
  );
  if (!rows[0]) { res.status(404).json({ error: 'That student does not have this assignment.' }); return null; }
  return { assignment, student: rows[0] };
}

// One student's mock exam for marking: every question with its mark scheme, the answer, the AI's suggestion
// and the teacher's mark so far.
router.get('/:id/students/:studentId/mock', wrap(async (req, res) => {
  const found = await findMockStudent(req, res);
  if (!found) return;
  const { assignment, student } = found;
  if (student.submitted_at) await fillBlankAnswers(assignment.id, student.id);
  const { rows } = await query(
    `SELECT ${MARKING_COLUMNS}, p.label AS paper_label, aq.position,
            m.answer, m.saved_at, m.ai_mark, m.ai_ticked, m.ai_error, m.ai_feedback, m.mark, m.ticked, m.comment, m.marked_at
       FROM assignment_questions aq
       JOIN questions q ON q.id = aq.question_id
       JOIN papers p ON p.number = q.paper
       LEFT JOIN subjects sub ON sub.id = p.subject_id
       LEFT JOIN exam_papers e ON e.code = q.exam_code
       LEFT JOIN mock_answers m ON m.assignment_id = aq.assignment_id AND m.question_id = q.id AND m.student_id = $2
      WHERE aq.assignment_id = $1
      ORDER BY aq.position`,
    [assignment.id, student.id],
  );
  res.json({ assignment: { ...assignment, deadline: deadlineOf({ ...assignment, started_at: student.started_at }) }, student, questions: rows });
}));

// Ask the AI marker again for suggestions on every answer that has none (or failed). Waits for it to finish.
router.post('/:id/students/:studentId/suggest', wrap(async (req, res) => {
  const found = await findMockStudent(req, res);
  if (!found) return;
  if (!found.student.submitted_at) return res.status(409).json({ error: 'The student has not handed this mock exam in yet.' });
  await query(
    'UPDATE mock_answers SET ai_error = NULL WHERE assignment_id = $1 AND student_id = $2 AND ai_mark IS NULL',
    [found.assignment.id, found.student.id],
  );
  await suggestMarks(found.assignment.id, found.student.id);
  res.json({ done: true });
}));

// The mark a teacher sent for one answer → { mark, ticked, comment } or { error }.
function readMark(body, marks, criteria) {
  const { mark } = body;
  if (!Number.isInteger(mark) || mark < 0 || mark > marks) return { error: `The mark must be a whole number from 0 to ${marks}.` };
  const ticked = [...new Set((Array.isArray(body.ticked) ? body.ticked : [])
    .map(Number).filter((i) => Number.isInteger(i) && i >= 0 && i < criteria.length))].sort((a, b) => a - b);
  return { mark, ticked, comment: String(body.comment || '').trim().slice(0, 2000) };
}

// The teacher's mark for one answer: { mark, ticked?, comment? }
router.put('/:id/students/:studentId/mock/:questionId', wrap(async (req, res) => {
  const found = await findMockStudent(req, res);
  if (!found) return;
  if (!found.student.submitted_at) return res.status(409).json({ error: 'You can mark the answers once the student has handed the exam in.' });
  const q = await query(
    `SELECT q.marks, q.criteria FROM assignment_questions aq JOIN questions q ON q.id = aq.question_id
      WHERE aq.assignment_id = $1 AND q.id = $2`,
    [found.assignment.id, req.params.questionId],
  );
  if (!q.rows[0]) return res.status(404).json({ error: 'That question is not part of this mock exam.' });
  const { marks, criteria } = q.rows[0];
  const { error, mark, ticked, comment } = readMark(req.body, marks, criteria);
  if (error) return res.status(400).json({ error });
  await query(
    `INSERT INTO mock_answers (assignment_id, student_id, question_id, mark, ticked, comment, marked_at)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     ON CONFLICT (assignment_id, student_id, question_id)
     DO UPDATE SET mark = EXCLUDED.mark, ticked = EXCLUDED.ticked, comment = EXCLUDED.comment, marked_at = now()`,
    [found.assignment.id, found.student.id, req.params.questionId, mark, ticked, comment],
  );
  res.json({ saved: true });
}));

// Accept every AI suggestion the teacher has not changed, for one student.
router.post('/:id/students/:studentId/accept-ai', wrap(async (req, res) => {
  const found = await findMockStudent(req, res);
  if (!found) return;
  const { rowCount } = await query(
    `UPDATE mock_answers SET mark = ai_mark, ticked = coalesce(ai_ticked, '{}'), marked_at = now()
      WHERE assignment_id = $1 AND student_id = $2 AND mark IS NULL AND ai_mark IS NOT NULL`,
    [found.assignment.id, found.student.id],
  );
  res.json({ accepted: rowCount });
}));

// The teacher's overall comment for one student: { comment }
router.put('/:id/students/:studentId/comment', wrap(async (req, res) => {
  const found = await findStudent(req, res);
  if (!found) return;
  await query(
    'UPDATE assignment_students SET teacher_comment = $3 WHERE assignment_id = $1 AND student_id = $2',
    [found.assignment.id, found.student.id, String(req.body.comment || '').slice(0, 4000)],
  );
  res.json({ saved: true });
}));

// Release the results: students who handed in see their marks. Every marked answer is also saved as an
// attempt (marked by the teacher), so the mock counts in the student's progress. Refused while any handed-in
// answer is still unmarked, unless { force: true }, which releases the marked answers only.
router.post('/:id/release', wrap(async (req, res) => {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });
  if (assignment.kind !== 'mock') return res.status(400).json({ error: 'This assignment is not a mock exam.' });
  if (assignment.results_released_at) return res.status(409).json({ error: 'The results are already released.' });
  await settleExpired(assignment.id);
  const unmarked = await query(
    `SELECT count(*)::int AS n FROM mock_answers m
       JOIN assignment_students ast ON ast.assignment_id = m.assignment_id AND ast.student_id = m.student_id
      WHERE m.assignment_id = $1 AND ast.submitted_at IS NOT NULL AND m.mark IS NULL`,
    [assignment.id],
  );
  if (unmarked.rows[0].n > 0 && !req.body.force) {
    return res.status(409).json({ error: `${unmarked.rows[0].n} answers are not marked yet.`, unmarked: unmarked.rows[0].n });
  }
  await inTransaction(async (client) => {
    await client.query(
      `INSERT INTO attempts (user_id, question_id, answer, ticked, awarded, marks, assignment_id, marked_by)
       SELECT m.student_id, m.question_id, m.answer, m.ticked, m.mark, q.marks, m.assignment_id, 'teacher'
         FROM mock_answers m
         JOIN questions q ON q.id = m.question_id
         JOIN assignment_students ast ON ast.assignment_id = m.assignment_id AND ast.student_id = m.student_id
        WHERE m.assignment_id = $1 AND ast.submitted_at IS NOT NULL AND m.mark IS NOT NULL`,
      [assignment.id],
    );
    await client.query('UPDATE assignments SET results_released_at = now() WHERE id = $1', [assignment.id]);
  });
  res.json({ released: true });
}));

// Start AI suggestions for every handed-in student who has none yet (e.g. after a server restart).
router.post('/:id/suggest-all', wrap(async (req, res) => {
  const assignment = await findAssignment(req, Number(req.params.id));
  if (!assignment || assignment.kind !== 'mock') return res.status(404).json({ error: 'Mock exam not found.' });
  const { rows } = await query('SELECT student_id FROM assignment_students WHERE assignment_id = $1 AND submitted_at IS NOT NULL', [assignment.id]);
  for (const r of rows) queueSuggestions(assignment.id, r.student_id);
  res.json({ queued: rows.length });
}));

export default router;
