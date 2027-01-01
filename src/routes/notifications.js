import { Router } from 'express';
import { query } from '../db.js';
import { FINISHED } from '../finished.js';
import { IS_THEIR_TEACHER, UNDECIDED } from '../left.js';
import { isStaff, requireApproved, requireAuth, wrap } from '../auth.js';
import { roomsOf } from './chat.js';
import { scope } from './teacher.js';

// The bell at the top of every page: what happened in the last two weeks, newest first. Nothing is stored for it. Each
// notification is read from the data it is about, so it goes away by itself when, for example, the homework is deleted.
// Opening the bell saves the time; everything newer counts as unread. The website turns `kind` into words and a link.
const router = Router();
router.use(requireAuth, requireApproved);

const SINCE = "now() - interval '14 days'";
const MOST = 40;

async function forStudent(id) {
  const { rows } = await query(
    `SELECT CASE WHEN a.kind = 'mock' THEN 'new_mock' ELSE 'new_homework' END AS kind, ast.assigned_at AS at, a.id, a.title, NULL::int AS count
       FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
      WHERE ast.student_id = $1 AND ast.assigned_at > ${SINCE}
     UNION ALL
     SELECT 'due', a.due_at - interval '1 day', a.id, a.title, NULL
       FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
      WHERE ast.student_id = $1 AND ast.submitted_at IS NULL AND now() BETWEEN a.due_at - interval '1 day' AND a.due_at
     UNION ALL
     SELECT 'results', a.results_released_at, a.id, a.title, NULL
       FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
      WHERE ast.student_id = $1 AND a.kind = 'mock' AND ast.submitted_at IS NOT NULL AND a.results_released_at > ${SINCE}
     UNION ALL
     SELECT 'checked', max(t.checked_at), a.id, a.title, count(*)::int
       FROM attempts t JOIN assignments a ON a.id = t.assignment_id AND a.kind <> 'mock'
      WHERE t.user_id = $1 AND t.checked_at > ${SINCE} GROUP BY a.id
      ORDER BY at DESC LIMIT ${MOST}`,
    [id],
  );
  return rows;
}

// Handed-in homework whose teacher has not said yet whether they check it.
export const ASK = "(a.kind <> 'mock' AND a.review IS NULL)";

async function forTeacher(req) {
  const mine = '($1::boolean OR a.teacher_id = $2)';
  const own = [isStaff(req.role), req.userId];
  const { sql, params } = scope(req);
  const lists = await Promise.all([
    query(
      `SELECT CASE WHEN a.kind = 'mock' THEN 'mock_in' ELSE 'homework_in' END AS kind, ast.submitted_at AS at, a.id, a.title, s.id AS student_id, s.name AS who
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id JOIN users s ON s.id = ast.student_id
        WHERE ${mine} AND ast.submitted_at > ${SINCE} AND NOT (${ASK} AND a.teacher_id = $2) ORDER BY at DESC LIMIT ${MOST}`, own),
    query(
      `SELECT 'ask_check' AS kind, max(ast.submitted_at) AS at, a.id, a.title, count(*)::int AS count
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
        WHERE a.teacher_id = $1 AND ast.submitted_at > ${SINCE} AND ${ASK} GROUP BY a.id ORDER BY at DESC LIMIT ${MOST}`, [req.userId]),
    // Nobody but the teacher can mark these: drawn on paper, or the AI has failed for an hour.
    query(
      `SELECT 'to_mark' AS kind, max(greatest(t.created_at, ast.submitted_at)) AS at, a.id, a.title, s.id AS student_id, s.name AS who, count(*)::int AS count
         FROM attempts t JOIN assignments a ON a.id = t.assignment_id JOIN users s ON s.id = t.user_id JOIN questions q ON q.id = t.question_id
         JOIN assignment_students ast ON ast.assignment_id = a.id AND ast.student_id = s.id
        WHERE ${mine} AND t.marked_by = 'waiting' AND ast.submitted_at > ${SINCE}
          AND (q.answer_type = 'drawing' OR t.created_at < now() - interval '1 hour')
        GROUP BY a.id, s.id ORDER BY at DESC LIMIT ${MOST}`, own),
    query(
      `SELECT 'left' AS kind, ast.left_at AS at, a.id, a.title, s.id AS student_id, s.name AS who, ast.left_count AS count, ast.copy_count AS copies
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id JOIN users s ON s.id = ast.student_id
        WHERE ${IS_THEIR_TEACHER('$1')} AND ast.left_at > ${SINCE} AND ${UNDECIDED} ORDER BY at DESC LIMIT ${MOST}`, [req.userId]),
    query(
      `SELECT 'unfinished' AS kind, a.due_at AS at, a.id, a.title, count(*)::int AS count
         FROM assignment_students ast JOIN assignments a ON a.id = ast.assignment_id
        WHERE ${mine} AND a.due_at > ${SINCE} AND a.due_at <= now() AND NOT ${FINISHED} GROUP BY a.id ORDER BY at DESC LIMIT ${MOST}`, own),
    query(`SELECT 'sign_up' AS kind, max(s.created_at) AS at, count(*)::int AS count FROM users s WHERE ${sql} AND s.status = 'pending' HAVING count(*) > 0`, params),
    query(
      `SELECT 'feedback' AS kind, max(t.created_at) AS at, count(*)::int AS count FROM attempts t JOIN users s ON s.id = t.user_id
        WHERE ${sql} AND t.ai_feedback IS NOT NULL AND t.feedback_seen_at IS NULL HAVING count(*) > 0`, params),
    req.role === 'super_admin'
      ? query("SELECT 'request' AS kind, max(created_at) AS at, count(*)::int AS count FROM change_requests WHERE status = 'new' HAVING count(*) > 0")
      : { rows: [] },
  ]);
  return lists.flatMap((l) => l.rows);
}

router.get('/', wrap(async (req, res) => {
  const [own, rooms, { rows: [me] }] = await Promise.all([
    req.role === 'student' ? forStudent(req.userId) : forTeacher(req),
    roomsOf(req.userId, req.role),
    // Somebody who never opened the bell starts with the last day.
    query("SELECT coalesce(notified_at, now() - interval '1 day') AS seen FROM users WHERE id = $1", [req.userId]),
  ]);
  const chats = rooms.filter((r) => r.last && (r.unread || r.reports)).map((r) => ({
    kind: r.reports ? 'report' : 'chat', at: new Date(r.last.created_at), id: r.id, title: [r.name, r.subject_name].filter(Boolean).join(' · '), count: r.reports || r.unread,
  }));
  const items = [...own, ...chats].sort((a, b) => b.at - a.at).slice(0, MOST).map((n) => ({ ...n, unread: n.at > me.seen }));
  res.json({ items, unread: items.filter((n) => n.unread).length });
}));

router.post('/seen', wrap(async (req, res) => {
  await query('UPDATE users SET notified_at = now() WHERE id = $1', [req.userId]);
  res.json({ ok: true });
}));

export default router;
