import { query } from './db.js';
import { passwordProblem } from './security.js';

// Grades 4–6 are Cambridge Primary, 7–8 Lower Secondary, 9 takes Cambridge IGCSE, grades 10–12 take AS & A Level.
// SIGN_UP: the grades that may make an account themselves. Younger students are added by the school.
export const SIGN_UP = [9, 10, 11, 12];
export const LEVEL_NAMES = { primary: 'Primary', lower: 'Lower Secondary', igcse: 'IGCSE', alevel: 'A Level' };
export const levelForGrade = (grade) => ([4, 5, 6].includes(grade) ? 'primary' : [7, 8].includes(grade) ? 'lower'
  : grade === 9 ? 'igcse' : [10, 11, 12].includes(grade) ? 'alevel' : null);
// Younger students have no chat, competition, duels or "who is online": see requireApproved in src/auth.js.
export const isYoung = (grade) => Boolean(grade) && grade < 9;
export const YOUNG_SUBJECTS = { primary: { code: '0059', name: 'Computer Science, grades 4–6 (0059)' }, lower: { code: '0860', name: 'Computer Science, grades 7–8 (0860)' } };

// Grade 9 may also take an A Level subject that is open to all grades, such as Business.
export const fitsGrade = (subject, grade) => (subject.all_grades && Number(grade) >= 9) || subject.level === levelForGrade(Number(grade));

// A student's subjects as one row: a JSON list plus comma-separated subject and teacher names.
// Used as a LATERAL subquery; alias is the users table alias of the student.
export const STUDENT_SUBJECTS_SQL = (alias) => `
  SELECT json_agg(json_build_object('class_id', ss.class_id, 'class_name', c.name, 'subject_id', sub.id, 'code', sub.code, 'name', sub.name, 'level', sub.level,
                                    'teacher_id', ss.teacher_id, 'teacher_name', t.name) ORDER BY ss.position, sub.name) AS subjects,
         string_agg(sub.name, ', ' ORDER BY ss.position, sub.name) AS subject_name,
         string_agg(DISTINCT t.name, ', ') AS teacher_name
    FROM student_subjects ss
    JOIN subjects sub ON sub.id = ss.subject_id
    LEFT JOIN users t ON t.id = ss.teacher_id
    LEFT JOIN classes c ON c.id = ss.class_id
   WHERE ss.student_id = ${alias}.id`;

export const USERNAME_RE = /^[a-z0-9._-]{3,30}$/;
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Appearance and study preferences a user can change on the Account page.
const SETTING_RULES = {
  theme: ['system', 'light', 'dark'],
  accent: ['purple', 'blue', 'teal', 'rose', 'amber'],
  fontSize: ['small', 'medium', 'large'],
  font: ['inter', 'readable'],
  reduceMotion: 'boolean',
  compact: 'boolean',
  showStreak: 'boolean',
  showOnline: 'boolean',
  showRating: 'boolean', // the competition at the top of their own pages
  duels: 'boolean', // others may ask them for a duel
  defaultPaper: [null, 1, 2, 3, 4, 11, 12],
  dailyGoal: 'goal',
  tour: 'boolean', // was asked about the tour before January 2027; only new people were
  toured: 'boolean', // saw the tour that everybody gets once, or stopped it
};

const DEFAULT_SETTINGS = {
  theme: 'system',
  accent: 'purple',
  fontSize: 'medium',
  font: 'inter',
  reduceMotion: false,
  compact: false,
  showStreak: true,
  showOnline: true,
  showRating: true,
  duels: true,
  defaultPaper: null,
  dailyGoal: 10,
};

export function cleanSettings(input) {
  const out = {};
  for (const [key, rule] of Object.entries(SETTING_RULES)) {
    if (!(key in (input || {}))) continue;
    const value = input[key];
    if (rule === 'boolean' && typeof value === 'boolean') out[key] = value;
    else if (rule === 'goal' && Number.isInteger(value) && value >= 1 && value <= 100) out[key] = value;
    else if (Array.isArray(rule) && rule.includes(value)) out[key] = value;
  }
  return out;
}

// Full profile of one user, as sent to the browser (never includes the password hash).
// tour: everybody gets the tour once. 'new' at the first login, 'all' for people who were here before, null after it.
// subject_name and teacher_name list every subject and teacher of a student, e.g. "Chemistry (9701), Biology (9700)".
export async function loadProfile(id) {
  const { rows } = await query(
    `SELECT u.id, u.username, u.student_id, u.name, u.email, u.role, u.status, u.grade, u.class_name, u.subject_id, u.teacher_id,
            u.settings, u.created_at, u.google_sub IS NOT NULL AS google_linked, u.id_login,
            CASE WHEN coalesce((u.settings->>'toured')::boolean, false) THEN NULL
                 WHEN coalesce((u.settings->>'tour')::boolean, false) OR EXISTS (SELECT 1 FROM attempts WHERE user_id = u.id) OR EXISTS (SELECT 1 FROM assignments WHERE teacher_id = u.id) THEN 'all'
                 WHEN (SELECT count(*) FROM security_events WHERE user_id = u.id AND kind = 'login') <= 1 THEN 'new' ELSE 'all' END AS tour,
            coalesce(ss.subjects, '[]') AS subjects, ss.subject_name, ss.teacher_name,
            coalesce((SELECT json_agg(json_build_object('id', ts.subject_id, 'name', sx.name) ORDER BY sx.name)
                        FROM teacher_subjects ts JOIN subjects sx ON sx.id = ts.subject_id
                       WHERE ts.teacher_id = u.id), '[]') AS teaches
       FROM users u
       LEFT JOIN LATERAL (${STUDENT_SUBJECTS_SQL('u')}) ss ON true
      WHERE u.id = $1`,
    [id],
  );
  const user = rows[0];
  if (user) {
    user.settings = { ...DEFAULT_SETTINGS, ...user.settings };
    user.level = levelForGrade(user.grade);
  }
  return user || null;
}

// Checks a student's grade and subject choices: [{ subject_id, teacher_id }, ...].
// Every subject must be at the level of the grade, and every teacher must teach their subject
// (a subject nobody teaches yet is taken without a teacher).
// Returns { grade, pairs } or { error }.
export async function checkStudentChoices(gradeValue, list) {
  const grade = Number(gradeValue);
  const level = levelForGrade(grade);
  if (!level) return { error: 'Choose the grade, from 4 to 12.' };
  const items = Array.isArray(list) ? list : [];
  // teacher_id is null for a subject that has no teacher yet: an admin approves the student and assigns one later.
  // class_id: a number joins that class, null leaves the class, undefined keeps the one they are in.
  const pairs = items.map((x) => ({
    subject_id: Number(x?.subject_id),
    teacher_id: Number(x?.teacher_id) || null,
    ...(x?.class_id !== undefined && { class_id: Number(x.class_id) || null }),
  }));
  if (!pairs.length) return { error: 'Choose at least one subject.' };
  if (pairs.length > 10) return { error: 'Choose at most 10 subjects.' };
  if (new Set(pairs.map((p) => p.subject_id)).size !== pairs.length) return { error: 'Each subject can only be chosen once.' };

  const { rows } = await query(
    `SELECT s.id, s.name, s.level, s.all_grades, coalesce(array_agg(ts.teacher_id) FILTER (WHERE t.id IS NOT NULL), '{}') AS teachers
       FROM subjects s
       LEFT JOIN teacher_subjects ts ON ts.subject_id = s.id
       LEFT JOIN users t ON t.id = ts.teacher_id AND t.role IN ('teacher', 'admin', 'super_admin') AND t.status = 'approved'
      WHERE s.id = ANY($1) GROUP BY s.id`,
    [pairs.map((p) => p.subject_id).filter(Number.isInteger)],
  );
  for (const p of pairs) {
    const subject = rows.find((r) => r.id === p.subject_id);
    if (!subject) return { error: 'One of the chosen subjects does not exist.' };
    if (!fitsGrade(subject, grade)) {
      return { error: `${subject.name} is ${LEVEL_NAMES[subject.level]}. Grade ${grade} students take ${LEVEL_NAMES[level]} subjects.` };
    }
    if (p.class_id) {
      const { rows: [cls] } = await query('SELECT subject_id, teacher_id, grade FROM classes WHERE id = $1', [p.class_id]);
      if (!cls || cls.subject_id !== p.subject_id || (cls.grade && cls.grade !== grade)) {
        return { error: `Choose your class for ${subject.name}.` };
      }
      // The class decides the teacher.
      p.teacher_id = cls.teacher_id;
    }
    if (subject.teachers.length ? !subject.teachers.includes(p.teacher_id) : p.teacher_id !== null) {
      return { error: `Choose your teacher for ${subject.name}.` };
    }
  }
  return { grade, pairs };
}

// Replaces a student's subjects (inside a transaction: pass the client).
// The first subject is also kept in users.subject_id / users.teacher_id.
// Throws a 409 when a class being joined has no place left.
export async function setStudentSubjects(client, studentId, pairs) {
  const { rows: before } = await client.query('SELECT subject_id, teacher_id, class_id FROM student_subjects WHERE student_id = $1', [studentId]);
  await client.query('DELETE FROM student_subjects WHERE student_id = $1', [studentId]);
  for (const [i, p] of pairs.entries()) {
    const had = before.find((b) => b.subject_id === p.subject_id);
    const classId = p.class_id !== undefined ? p.class_id : (had?.teacher_id === p.teacher_id ? had.class_id : null);
    if (classId && classId !== had?.class_id) await takePlace(client, classId);
    await client.query(
      'INSERT INTO student_subjects (student_id, subject_id, teacher_id, position, class_id) VALUES ($1, $2, $3, $4, $5)',
      [studentId, p.subject_id, p.teacher_id, i, classId],
    );
  }
  await client.query('UPDATE users SET subject_id = $2, teacher_id = $3 WHERE id = $1',
    [studentId, pairs[0]?.subject_id ?? null, pairs[0]?.teacher_id ?? null]);
}

// Locks the class until the transaction ends, so two students cannot both take its last place.
// Students waiting for approval hold a place; blocked students do not.
async function takePlace(client, classId) {
  const { rows: [cls] } = await client.query('SELECT name, capacity FROM classes WHERE id = $1 FOR UPDATE', [classId]);
  if (!cls?.capacity) return;
  const { rows: [{ n }] } = await client.query(`SELECT ${PLACES_TAKEN_SQL('$1')} AS n`, [classId]);
  if (n >= cls.capacity) {
    throw Object.assign(new Error(`Class ${cls.name} is full. Choose another class, or ask your teacher.`), { status: 409 });
  }
}

export const PLACES_TAKEN_SQL = (classId) => `(SELECT count(*)::int FROM student_subjects x JOIN users u ON u.id = x.student_id
  WHERE x.class_id = ${classId} AND u.status <> 'rejected')`;

// Subject choices from a request body: { subjects: [{ subject_id, teacher_id }] },
// or the older single { subject_id, teacher_id }. undefined when the body has neither.
export function choicesFromBody(body) {
  if (body.subjects !== undefined) return body.subjects;
  if (body.subject_id !== undefined) return [{ subject_id: body.subject_id, teacher_id: body.teacher_id }];
  return undefined;
}

// The student's current choices, in the same shape checkStudentChoices returns.
export function currentPairs(profile) {
  return (profile.subjects || []).map((s) => ({ subject_id: s.subject_id, teacher_id: s.teacher_id }));
}

// True when the new choices add a subject/teacher pair the student did not have before
// (that teacher has not approved them yet). Dropping a subject needs no approval.
export function addsNewTeacher(before, after) {
  const key = (p) => `${p.subject_id}:${p.teacher_id}`;
  const had = new Set(before.map(key));
  return after.some((p) => !had.has(key(p)));
}

// A student's class, checked against the classes list: { class_name } with the list's own spelling, or { error }.
// While the list is empty any class name is accepted, so sign-up works before staff have added classes.
export async function checkClass(value, grade) {
  const name = String(value ?? '').trim();
  if (!name) return { error: 'Choose a class.' };
  const { rows } = await query('SELECT name, grade FROM classes WHERE lower(name) = lower($1)', [name]);
  if (!rows[0]) {
    // Only the school's own list limits what can be typed, not the classes teachers made for a subject.
    const { rows: [{ count }] } = await query('SELECT count(*)::int FROM classes WHERE subject_id IS NULL');
    return count ? { error: `There is no class called ${name}.` } : { class_name: name };
  }
  if (rows[0].grade && grade && rows[0].grade !== Number(grade)) {
    return { error: `${rows[0].name} is a Grade ${rows[0].grade} class.` };
  }
  return { class_name: rows[0].name };
}

// Checks the fields of a new account and that its login name and email are free.
// Returns { name, username, email, password } or { error, status }.
export async function checkNewLogin(body) {
  const name = String(body.name || '').trim();
  const username = String(body.username || '').trim().toLowerCase();
  const email = String(body.email || '').trim().toLowerCase() || null;
  const password = String(body.password || '');
  const bad = (error) => ({ error, status: 400 });
  if (!name) return bad('Enter a name.');
  if (!USERNAME_RE.test(username)) return bad('Login name must be 3–30 characters: letters, numbers, dots, dashes or underscores.');
  if (email && !EMAIL_RE.test(email)) return bad('Enter a valid email address, or leave it empty.');
  const weak = passwordProblem(password, { name, username });
  if (weak) return bad(weak);
  const taken = await query(
    `SELECT lower(username) = $1 OR lower(student_id) = $1 AS same_username FROM users
      WHERE lower(username) = $1 OR lower(student_id) = $1 OR ($2::text IS NOT NULL AND lower(email) = $2)`,
    [username, email],
  );
  if (taken.rowCount) {
    return { error: taken.rows[0].same_username ? 'That login name is already taken.' : 'An account with that email already exists.', status: 409 };
  }
  return { name, username, email, password };
}

// "Yo'ldasheva Shodiya" and "shodiya yoldasheva" are the same name: capitals, apostrophes (there are many
// kinds in Uzbek names), accents and the order of the words do not matter. Every word must be there.
export const nameKey = (name) => String(name ?? '').normalize('NFD').toLowerCase()
  .replace(/[\p{M}'’‘`´ʻʼ′]/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');

// Student IDs: 4–20 letters, digits or dashes, e.g. 482917 or NL-2026-014.
export const STUDENT_ID_RE = /^[A-Za-z0-9-]{4,20}$/;

async function idFree(db, id, exceptUserId) {
  const { rowCount } = await db.query(
    'SELECT 1 FROM users WHERE id <> $2 AND (lower(student_id) = lower($1) OR lower(username) = lower($1))',
    [id, exceptUserId ?? 0],
  );
  return rowCount === 0;
}

// Checks a student ID typed by a teacher: { student_id } or { error }. Empty means "pick one for me": { student_id: null }.
export async function checkStudentId(value, exceptUserId) {
  const id = String(value ?? '').trim();
  if (!id) return { student_id: null };
  if (!STUDENT_ID_RE.test(id)) return { error: 'A student ID is 4–20 letters, digits or dashes, e.g. 482917.' };
  if (!(await idFree({ query }, id, exceptUserId))) return { error: `The ID ${id} is already used by another account.` };
  return { student_id: id };
}

// A new random 6-digit student ID that no account uses yet.
async function newStudentId(db = { query }) {
  for (;;) {
    const id = String(100000 + Math.floor(Math.random() * 900000));
    if (await idFree(db, id)) return id;
  }
}

// Gives an approved student an ID if they have none (inside a transaction: pass the client).
export async function ensureStudentId(client, userId) {
  const { rows } = await client.query(`SELECT student_id FROM users WHERE id = $1 AND role = 'student'`, [userId]);
  if (!rows[0] || rows[0].student_id) return;
  await client.query('UPDATE users SET student_id = $2 WHERE id = $1', [userId, await newStudentId(client)]);
}

// The student ID and login name of a new student account. The ID is the one typed in, or a new one;
// without a login name the student's login name is their ID. Returns { student_id, username } or { error }.
export async function newStudentLogin(body) {
  const typed = await checkStudentId(body.student_id);
  if (typed.error) return typed;
  const studentId = typed.student_id || await newStudentId();
  return { student_id: studentId, username: String(body.username || '').trim().toLowerCase() || studentId.toLowerCase() };
}

// Changes a student's ID (inside a transaction: pass the client). A login name that was the old ID follows it.
export async function setStudentId(client, userId, studentId) {
  await client.query(
    `UPDATE users SET username = CASE WHEN lower(username) = lower(student_id) THEN lower($2) ELSE username END,
                      student_id = $2
      WHERE id = $1`,
    [userId, studentId],
  );
}
