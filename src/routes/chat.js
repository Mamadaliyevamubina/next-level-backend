import { chatClosed } from '../classTest.js';
import { Router } from 'express';
import { query } from '../db.js';
import { isStaff, requireApproved, requireAuth, wrap } from '../auth.js';

// Class chat: one shared room per school class (10A), never private messages. The database has one class for each
// subject of 10A, so a room is all classes with the same name and grade, and every message belongs to one of them: that
// is its subject tag. Students of the class write in it; the class's teachers (and admins) read everything, including
// removed messages, and see the messages with their own subject first. Access is checked on every request.
const router = Router();
router.use(requireAuth, requireApproved);

const MAX_LENGTH = 500;
const PAGE = 50;
const EMOJIS = ['👍', '❤️', '😂', '🔥', '👏', '🎉', '🤔', '🙏']; // friendly ones only; the website shows the same (lib/chat.js)
const BURST = 8; // messages per person in 30 seconds

// Student u belongs to class c: they joined it, or, for an older class without a subject, they have its name
// and its teacher. (A student can type any class name, but a new teacher has to approve them.)
const MEMBER_SQL = `u.role = 'student' AND u.status = 'approved' AND EXISTS (
  SELECT 1 FROM student_subjects x WHERE x.student_id = u.id AND (x.class_id = c.id
     OR (c.subject_id IS NULL AND c.teacher_id IS NOT NULL AND x.teacher_id = c.teacher_id AND lower(u.class_name) = lower(c.name))))`;

// Reports the teacher has not dealt with yet.
const OPEN_REPORTS_SQL = `(SELECT count(*)::int FROM class_message_reports r
  WHERE r.message_id = m.id AND r.created_at > coalesce(m.reviewed_at, '-infinity'))`;

// The reactions to message m, the oldest kind first, so that they stay in their places. $2 = user.
const REACTIONS_SQL = `coalesce((SELECT json_agg(json_build_object('emoji', z.emoji, 'count', z.n, 'mine', z.mine, 'who', z.who) ORDER BY z.since, z.emoji)
  FROM (SELECT e.emoji, count(*)::int AS n, bool_or(e.user_id = $2) AS mine, min(e.created_at) AS since, (array_agg(u.name ORDER BY e.created_at))[1:20] AS who
          FROM class_message_reactions e JOIN users u ON u.id = e.user_id WHERE e.message_id = m.id GROUP BY e.emoji) z), '[]')`;

// The rooms this account may open. $1 = user, $2 = is an admin. A room has the number of its first class, and any of its
// classes' numbers opens it. mine: the subjects a student takes, or a teacher teaches.
const ROOMS_SQL = `
  SELECT min(z.id) AS id, min(z.name) AS name, z.grade, bool_or(z.chat_open) AS open, bool_or(z.teacher_id IS NOT NULL) AS has_teacher,
         bool_or(z.supervisor) AS supervisor, bool_or(z.muted) AS muted, array_agg(z.id ORDER BY z.id) AS class_ids,
         string_agg(DISTINCT z.teacher_name, ', ') AS teacher_name,
         coalesce(array_agg(z.id) FILTER (WHERE z.mine), '{}') AS mine,
         json_agg(json_build_object('id', z.id, 'subject', z.subject_name, 'teacher', z.teacher_name, 'mine', z.mine) ORDER BY z.subject_name, z.id) AS tags
    FROM (SELECT c.id, c.name, c.grade, c.chat_open, c.teacher_id, s.name AS subject_name, t.name AS teacher_name,
                 ($2::boolean OR (u.role <> 'student' AND c.teacher_id = u.id)) AS supervisor,
                 ((u.role <> 'student' AND c.teacher_id = u.id) OR (${MEMBER_SQL})) IS TRUE AS mine,
                 EXISTS (SELECT 1 FROM class_chat_mutes k WHERE k.class_id = c.id AND k.user_id = u.id) AS muted
            FROM classes c JOIN users u ON u.id = $1
            LEFT JOIN subjects s ON s.id = c.subject_id LEFT JOIN users t ON t.id = c.teacher_id
           WHERE coalesce(c.grade, 9) >= 9) z
   GROUP BY lower(btrim(z.name)), z.grade
  HAVING $2::boolean OR bool_or(z.mine)`;

const wholeId = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : 0);

// Loads the room into req.room, or answers 404: outsiders are not told whether the class exists.
const room = wrap(async (req, res, next) => {
  const { rows } = await query(`SELECT * FROM (${ROOMS_SQL}) q WHERE $3 = ANY(q.class_ids)`, [req.userId, isStaff(req.role), wholeId(req.params.classId)]);
  if (!rows[0]) return res.status(404).json({ error: 'This class chat does not exist, or you are not in the class.' });
  req.room = rows[0];
  next();
});
const supervisorOnly = (req, res, next) => (req.room.supervisor ? next() : res.status(403).json({ error: 'Only a teacher of this class can do that.' }));

const message = wrap(async (req, res, next) => {
  const { rows } = await query('SELECT * FROM class_messages WHERE id = $1 AND class_id = ANY($2)', [wholeId(req.params.id), req.room.class_ids]);
  if (!rows[0]) return res.status(404).json({ error: 'That message does not exist.' });
  req.message = rows[0];
  next();
});

// The chats of one account, with what is new in them. Also used by the notifications.
export async function roomsOf(userId, role) {
  const { rows } = await query(
    `SELECT q.*, n.unread, n.unread_mine,
            CASE WHEN q.supervisor THEN (SELECT count(*)::int FROM class_messages m WHERE m.class_id = ANY(q.class_ids) AND ${OPEN_REPORTS_SQL} > 0) ELSE 0 END AS reports,
            (SELECT count(DISTINCT u.id)::int FROM classes c JOIN users u ON ${MEMBER_SQL} WHERE c.id = ANY(q.class_ids)) AS students,
            (SELECT json_build_object('id', m.id, 'author', m.author_name, 'mine', coalesce(m.user_id = $1, false), 'tag', m.class_id, 'body', left(m.body, 120), 'created_at', m.created_at)
               FROM class_messages m WHERE m.class_id = ANY(q.class_ids) AND m.removed_at IS NULL ORDER BY m.id DESC LIMIT 1) AS last
       FROM (${ROOMS_SQL}) q
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS unread, count(*) FILTER (WHERE m.class_id = ANY(q.mine))::int AS unread_mine
           FROM class_messages m WHERE m.class_id = ANY(q.class_ids) AND m.removed_at IS NULL AND m.user_id IS DISTINCT FROM $1
            AND m.id > coalesce((SELECT max(last_id) FROM class_chat_reads d WHERE d.class_id = ANY(q.class_ids) AND d.user_id = $1), 0)) n
      ORDER BY q.grade NULLS LAST, q.name`,
    [userId, isStaff(role)],
  );
  return rows;
}
router.get('/rooms', wrap(async (req, res) => res.json({ rooms: await roomsOf(req.userId, req.role) })));

// The newest messages, oldest first. ?before=<id> gives the page above. Students never receive the text of a removed message.
router.get('/:classId/messages', room, wrap(async (req, res) => {
  const { supervisor } = req.room;
  const before = wholeId(req.query.before);
  const { rows } = await query(
    `SELECT m.id, m.class_id, m.user_id, m.author_name, m.by_teacher, m.body, m.created_at, m.removed_at, m.removed_by_teacher,
            r.id AS reply_id, r.author_name AS reply_author, r.body AS reply_body, r.removed_at AS reply_removed,
            CASE WHEN m.user_id = $2 THEN (SELECT count(DISTINCT d.user_id)::int FROM class_chat_reads d WHERE d.class_id = ANY($1) AND d.user_id <> $2 AND d.last_id >= m.id) END AS seen,
            ${OPEN_REPORTS_SQL} AS reports, ${REACTIONS_SQL} AS reactions,
            EXISTS (SELECT 1 FROM class_message_reports r WHERE r.message_id = m.id AND r.user_id = $2) AS reported
       FROM class_messages m LEFT JOIN class_messages r ON r.id = m.reply_to AND r.class_id = ANY($1)
      WHERE m.class_id = ANY($1) AND ($3 = 0 OR m.id < $3) ORDER BY m.id DESC LIMIT ${PAGE + 1}`,
    [req.room.class_ids, req.userId, before],
  );
  const page = rows.slice(0, PAGE);
  const { rows: [read] } = await query('SELECT max(last_id) AS last_id FROM class_chat_reads WHERE class_id = ANY($1) AND user_id = $2', [req.room.class_ids, req.userId]);
  const { rows: [pinned] } = await query(
    `SELECT id, author_name AS author, body FROM class_messages
      WHERE class_id = ANY($1) AND pinned_at IS NOT NULL AND removed_at IS NULL ORDER BY pinned_at DESC LIMIT 1`, [req.room.class_ids]);
  if (!before && page[0]) {
    await query(
      `INSERT INTO class_chat_reads (class_id, user_id, last_id) VALUES ($1, $2, $3)
       ON CONFLICT (class_id, user_id) DO UPDATE SET last_id = greatest(class_chat_reads.last_id, EXCLUDED.last_id)`,
      [req.room.id, req.userId, page[0].id],
    );
  }
  let students;
  if (supervisor) {
    ({ rows: students } = await query(
      `SELECT DISTINCT u.id, u.name, EXISTS (SELECT 1 FROM class_chat_mutes k WHERE k.class_id = ANY($1) AND k.user_id = u.id) AS muted
         FROM classes c JOIN users u ON ${MEMBER_SQL} WHERE c.id = ANY($1) ORDER BY u.name`,
      [req.room.class_ids],
    ));
  }
  res.json({
    room: req.room,
    more: rows.length > PAGE,
    read_to: read?.last_id || 0, // the newest message this person had seen before this request
    pinned: pinned || null,
    messages: page.reverse().map((m) => ({
      id: m.id, tag: m.class_id, author: m.author_name, author_id: m.user_id, by_teacher: m.by_teacher, mine: m.user_id === req.userId, created_at: m.created_at,
      removed: Boolean(m.removed_at), removed_by_teacher: m.removed_by_teacher,
      body: m.removed_at && !supervisor ? null : m.body,
      reply: m.reply_id ? { id: m.reply_id, author: m.reply_author, body: m.reply_removed && !supervisor ? null : m.reply_body.slice(0, 160) } : null,
      reactions: m.removed_at ? [] : m.reactions,
      ...(m.user_id === req.userId ? { seen: m.seen } : {}),
      ...(supervisor ? { reports: m.reports, user_id: m.by_teacher ? null : m.user_id } : { reported: m.reported }),
    })),
    ...(supervisor ? { students } : {}),
  });
}));

// Who may write and react now.
const mayWrite = wrap(async (req, res, next) => {
  const r = req.room;
  if (!r.has_teacher) return res.status(409).json({ error: 'This class has no teacher, so its chat is closed.' });
  if (!r.open) return res.status(409).json({ error: 'The chat is closed. The teacher can open it.' });
  if (r.muted && !r.supervisor) return res.status(403).json({ error: 'Your teacher has muted you in this chat. You can still read it.' });
  if (!r.supervisor && await chatClosed(req.userId)) return res.status(409).json({ error: 'Your class is writing a test. You can send messages when it is over.' });
  return next();
});

router.post('/:classId/messages', room, mayWrite, wrap(async (req, res) => {
  const { room: r } = req;
  const body = typeof req.body?.body === 'string' ? req.body.body.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (!body) return res.status(400).json({ error: 'Write a message first.' });
  if ([...body].length > MAX_LENGTH) return res.status(400).json({ error: `A message can have at most ${MAX_LENGTH} characters.` });
  // The tag says which subject the message is about: one of the writer's own. Admins may use any.
  const own = isStaff(req.role) ? r.class_ids : r.mine;
  const tag = own.length === 1 && req.body.tag === undefined ? own[0] : wholeId(req.body.tag);
  if (!own.includes(tag)) return res.status(400).json({ error: 'Choose the subject of your message first.' });
  const { rows: [{ n }] } = await query(
    `SELECT count(*)::int AS n FROM class_messages WHERE user_id = $1 AND created_at > now() - interval '30 seconds'`, [req.userId]);
  if (n >= BURST) return res.status(429).json({ error: 'You are writing very fast. Wait a few seconds, then send it again.' });
  const { rows } = await query(
    `INSERT INTO class_messages (class_id, user_id, author_name, by_teacher, body, reply_to)
     SELECT $1, id, name, $3, $4, (SELECT m.id FROM class_messages m WHERE m.id = $5 AND m.class_id = ANY($6) AND m.removed_at IS NULL)
       FROM users WHERE id = $2 RETURNING id`,
    [tag, req.userId, r.supervisor, body, wholeId(req.body.reply_to), r.class_ids],
  );
  res.status(201).json({ id: rows[0].id });
}));

// { emoji }: my reaction to a message, in place of the one before. null takes it back.
router.put('/:classId/messages/:id/reaction', room, message, mayWrite, wrap(async (req, res) => {
  const emoji = req.body?.emoji ?? null;
  if (emoji !== null && !EMOJIS.includes(emoji)) return res.status(400).json({ error: 'Choose one of the reactions.' });
  if (req.message.removed_at) return res.status(409).json({ error: 'This message has been removed.' });
  if (emoji) {
    await query(
      `INSERT INTO class_message_reactions (message_id, user_id, emoji) VALUES ($1, $2, $3)
       ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = EXCLUDED.emoji, created_at = now() WHERE class_message_reactions.emoji <> EXCLUDED.emoji`,
      [req.message.id, req.userId, emoji]);
  } else await query('DELETE FROM class_message_reactions WHERE message_id = $1 AND user_id = $2', [req.message.id, req.userId]);
  const { rows: [m] } = await query(`SELECT ${REACTIONS_SQL} AS reactions FROM class_messages m WHERE m.id = $1`, [req.message.id, req.userId]);
  res.json({ reactions: m.reactions });
}));

// A student can take back their own message; the teacher can remove any. The text stays on record for the teacher.
router.delete('/:classId/messages/:id', room, message, wrap(async (req, res) => {
  const { supervisor } = req.room;
  if (!supervisor && req.message.user_id !== req.userId) return res.status(403).json({ error: 'You can only remove your own messages.' });
  await query(
    `UPDATE class_messages SET removed_by_teacher = CASE WHEN removed_at IS NULL THEN $2 ELSE removed_by_teacher END,
            removed_at = coalesce(removed_at, now()), reviewed_at = CASE WHEN $2 THEN now() ELSE reviewed_at END WHERE id = $1`,
    [req.message.id, supervisor],
  );
  res.json({ ok: true });
}));

router.post('/:classId/messages/:id/report', room, message, wrap(async (req, res) => {
  const m = req.message;
  if (req.room.supervisor || m.by_teacher || m.user_id === req.userId) return res.status(400).json({ error: 'You cannot report this message.' });
  if (m.removed_at) return res.status(409).json({ error: 'This message has already been removed.' });
  await query('INSERT INTO class_message_reports (message_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [m.id, req.userId]);
  res.json({ ok: true });
}));

// The teacher has looked at the reports and the message is fine.
router.post('/:classId/messages/:id/keep', room, supervisorOnly, message, wrap(async (req, res) => {
  await query('UPDATE class_messages SET reviewed_at = now() WHERE id = $1', [req.message.id]);
  res.json({ ok: true });
}));

// One message stays at the top of the chat. Pinning another one replaces it.
router.put('/:classId/pin/:id', room, supervisorOnly, message, wrap(async (req, res) => {
  if (req.message.removed_at) return res.status(409).json({ error: 'This message has been removed.' });
  await query('UPDATE class_messages SET pinned_at = CASE WHEN id = $2 THEN now() END WHERE class_id = ANY($1) AND (id = $2 OR pinned_at IS NOT NULL)', [req.room.class_ids, req.message.id]);
  res.json({ pinned: true });
}));
router.delete('/:classId/pin', room, supervisorOnly, wrap(async (req, res) => {
  await query('UPDATE class_messages SET pinned_at = NULL WHERE class_id = ANY($1) AND pinned_at IS NOT NULL', [req.room.class_ids]);
  res.json({ pinned: false });
}));

router.patch('/:classId', room, supervisorOnly, wrap(async (req, res) => {
  if (typeof req.body?.open !== 'boolean') return res.status(400).json({ error: 'Say whether the chat is open.' });
  if (req.body.open && !req.room.has_teacher) return res.status(409).json({ error: 'Give this class a teacher before opening its chat.' });
  await query('UPDATE classes SET chat_open = $2 WHERE id = ANY($1)', [req.room.class_ids, req.body.open]);
  res.json({ open: req.body.open });
}));

router.put('/:classId/mutes/:userId', room, supervisorOnly, wrap(async (req, res) => {
  const { rowCount } = await query(
    `INSERT INTO class_chat_mutes (class_id, user_id)
     SELECT c.id, u.id FROM classes c JOIN users u ON ${MEMBER_SQL} WHERE c.id = ANY($1) AND u.id = $2
     ON CONFLICT (class_id, user_id) DO UPDATE SET created_at = class_chat_mutes.created_at`,
    [req.room.class_ids, wholeId(req.params.userId)],
  );
  if (!rowCount) return res.status(404).json({ error: 'That student is not in this class.' });
  res.json({ muted: true });
}));

router.delete('/:classId/mutes/:userId', room, supervisorOnly, wrap(async (req, res) => {
  await query('DELETE FROM class_chat_mutes WHERE class_id = ANY($1) AND user_id = $2', [req.room.class_ids, wholeId(req.params.userId)]);
  res.json({ muted: false });
}));

export default router;
