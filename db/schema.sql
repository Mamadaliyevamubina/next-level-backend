-- Next Level 9618 practice database.
-- Safe to run more than once: every statement only creates what is missing.

CREATE TABLE IF NOT EXISTS papers (
  number      INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS chapters (
  paper  INTEGER NOT NULL REFERENCES papers(number) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  name   TEXT NOT NULL,
  PRIMARY KEY (paper, number)
);

-- One row per past paper sitting, e.g. s24-21 = 9618/21 May/June 2024.
CREATE TABLE IF NOT EXISTS exam_papers (
  code   TEXT PRIMARY KEY,
  paper  INTEGER NOT NULL REFERENCES papers(number) ON DELETE CASCADE,
  label  TEXT NOT NULL,
  qp_url TEXT NOT NULL DEFAULT '',
  ms_url TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS questions (
  id           TEXT PRIMARY KEY,
  paper        INTEGER NOT NULL REFERENCES papers(number) ON DELETE CASCADE,
  exam_code    TEXT REFERENCES exam_papers(code) ON DELETE SET NULL,
  session      TEXT NOT NULL,
  variant      TEXT NOT NULL,
  label        TEXT NOT NULL,
  marks        INTEGER NOT NULL CHECK (marks >= 0),
  chapter      INTEGER NOT NULL,
  subtopic     TEXT NOT NULL DEFAULT '',
  prompt       TEXT NOT NULL,
  context_note TEXT NOT NULL DEFAULT '',
  answer_type  TEXT NOT NULL DEFAULT 'text',
  criteria     JSONB NOT NULL DEFAULT '[]',
  max_note     TEXT NOT NULL DEFAULT '',
  rejects      JSONB NOT NULL DEFAULT '[]',
  final_answer TEXT NOT NULL DEFAULT '',
  confidence   TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (paper, chapter) REFERENCES chapters(paper, number)
);
CREATE INDEX IF NOT EXISTS questions_paper_chapter_idx ON questions (paper, chapter);

CREATE TABLE IF NOT EXISTS subjects (
  id   SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  email         TEXT,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON users (lower(email));

-- Accounts: students sign up themselves and wait as "pending" until their teacher
-- (or you, in pgAdmin) sets status to 'approved'. Teachers are created by an admin.
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
UPDATE users SET username = lower(split_part(email, '@', 1)) || id WHERE username IS NULL;
ALTER TABLE users ALTER COLUMN username SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS users_username_idx ON users (lower(username));

ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'student'
  CHECK (role IN ('student', 'teacher', 'admin'));
-- Accounts that existed before approvals were added stay usable; new sign-ups start as pending.
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved'
  CHECK (status IN ('pending', 'approved', 'rejected'));
ALTER TABLE users ALTER COLUMN status SET DEFAULT 'pending';
ALTER TABLE users ADD COLUMN IF NOT EXISTS class_name TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS teacher_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS users_teacher_idx ON users (teacher_id);

-- Which subjects each teacher teaches (students pick a teacher for their subject).
CREATE TABLE IF NOT EXISTS teacher_subjects (
  teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (teacher_id, subject_id)
);

-- Every time a student marks an answer, a new attempt is stored.
-- "ticked" holds the indexes of the mark-scheme points the student earned.
CREATE TABLE IF NOT EXISTS attempts (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer      TEXT NOT NULL DEFAULT '',
  ticked      INTEGER[] NOT NULL DEFAULT '{}',
  awarded     INTEGER NOT NULL CHECK (awarded >= 0),
  marks       INTEGER NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attempts_user_question_idx ON attempts (user_id, question_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bookmarks (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, question_id)
);

-- Courses: each paper belongs to a subject (9618 A Level or 0478 IGCSE) and has a display label.
ALTER TABLE papers ADD COLUMN IF NOT EXISTS subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL;
ALTER TABLE papers ADD COLUMN IF NOT EXISTS label TEXT NOT NULL DEFAULT '';
-- Images cropped from the question paper (diagrams, tables, flowcharts) and from the mark scheme.
ALTER TABLE questions ADD COLUMN IF NOT EXISTS figures JSONB NOT NULL DEFAULT '[]';
ALTER TABLE questions ADD COLUMN IF NOT EXISTS answer_figures JSONB NOT NULL DEFAULT '[]';
-- The part of context_note that the question's pictures do not show, so the site prints it beside them.
ALTER TABLE questions ADD COLUMN IF NOT EXISTS context_text TEXT NOT NULL DEFAULT '';
-- Number and unit boxes with the accepted answers (src/numbers.js). Never sent to students: they get the names only.
ALTER TABLE questions ADD COLUMN IF NOT EXISTS answer_key JSONB;

-- Roles: student, teacher, admin, super_admin.
-- Super admins appoint admins; admins manage teachers and students.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('student', 'teacher', 'admin', 'super_admin'));
-- Who created or last changed the role of an account (an admin or super admin).
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- Assignments: a teacher picks questions (a quiz) and gives them to some of their students.
CREATE TABLE IF NOT EXISTS assignments (
  id           SERIAL PRIMARY KEY,
  teacher_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  due_at       TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assignments_teacher_idx ON assignments (teacher_id);

CREATE TABLE IF NOT EXISTS assignment_questions (
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  question_id   TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (assignment_id, question_id)
);

-- Which students got the assignment, and when they handed it in.
CREATE TABLE IF NOT EXISTS assignment_students (
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at  TIMESTAMPTZ,
  PRIMARY KEY (assignment_id, student_id)
);
CREATE INDEX IF NOT EXISTS assignment_students_student_idx ON assignment_students (student_id);

-- Answers given while solving an assignment are tagged with it.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS assignment_id INTEGER REFERENCES assignments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS attempts_assignment_idx ON attempts (assignment_id, user_id, question_id, created_at DESC)
  WHERE assignment_id IS NOT NULL;

-- Cambridge Principal Examiner Reports: comments on each exam paper (key messages, general comments)
-- and on each question part, loaded by db:setup from seed/examiner-reports.json.
CREATE TABLE IF NOT EXISTS examiner_reports (
  exam_code    TEXT PRIMARY KEY,  -- same code as exam_papers.code, e.g. ch-s24-42
  title        TEXT NOT NULL DEFAULT '',
  key_messages TEXT NOT NULL DEFAULT '',
  general      TEXT NOT NULL DEFAULT '',
  url          TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS examiner_comments (
  exam_code TEXT NOT NULL REFERENCES examiner_reports(exam_code) ON DELETE CASCADE,
  label     TEXT NOT NULL,         -- question label as in questions.label, e.g. 2(a)(i), or just 3
  comment   TEXT NOT NULL,
  PRIMARY KEY (exam_code, label)
);

-- Levels: Cambridge IGCSE syllabus codes start with 0 (0478, 0620), AS & A Level codes with 9 (9618, 9701, 9700).
-- Computer Science of the younger classes: 0059 Cambridge Primary (grades 4–6), 0860 Lower Secondary (grades 7–8).
-- The column is worked out from the code, so an older one (without these two) is simply made again.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
              WHERE d.adrelid = 'subjects'::regclass AND a.attname = 'level' AND pg_get_expr(d.adbin, d.adrelid) NOT LIKE '%0860%')
  THEN ALTER TABLE subjects DROP COLUMN level; END IF;
END $$;
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS level TEXT
  GENERATED ALWAYS AS (CASE WHEN code = '0059' THEN 'primary' WHEN code = '0860' THEN 'lower' WHEN code LIKE '0%' THEN 'igcse' ELSE 'alevel' END) STORED;

-- all_grades: an A Level subject that grade 9 takes as well (Business and Economics; set by src/content.js).
ALTER TABLE subjects ADD COLUMN IF NOT EXISTS all_grades BOOLEAN NOT NULL DEFAULT false;

-- Which question, note and flashcard files the server has loaded, so it only loads the ones that changed.
CREATE TABLE IF NOT EXISTS content_files (
  name      TEXT PRIMARY KEY,
  hash      TEXT NOT NULL,
  loaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A student's school grade decides their level: grade 9 takes IGCSE, grades 10–12 take A Level.
ALTER TABLE users ADD COLUMN IF NOT EXISTS grade INTEGER;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_grade_check;
ALTER TABLE users ADD CONSTRAINT users_grade_check CHECK (grade BETWEEN 4 AND 12);
-- Students from before grades existed: take the grade from the start of their class name (e.g. 9B → 9).
UPDATE users SET grade = substring(class_name FROM '^([4-9]|10|11|12)(?!\d)')::int
 WHERE role = 'student' AND grade IS NULL AND class_name ~ '^([4-9]|10|11|12)(?!\d)';

-- A student can take several subjects, each with its own teacher.
-- users.subject_id and users.teacher_id keep the first of them, for older screens and pgAdmin.
CREATE TABLE IF NOT EXISTS student_subjects (
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  teacher_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (student_id, subject_id)
);
CREATE INDEX IF NOT EXISTS student_subjects_teacher_idx ON student_subjects (teacher_id);
-- Students from before this table existed keep their one subject and teacher.
INSERT INTO student_subjects (student_id, subject_id, teacher_id)
SELECT id, subject_id, teacher_id FROM users
 WHERE role = 'student' AND subject_id IS NOT NULL
ON CONFLICT DO NOTHING;

-- Answers marked by the AI marker are tagged so teachers can tell them from self-marked ones.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS marked_by TEXT NOT NULL DEFAULT 'self'
  CHECK (marked_by IN ('self', 'ai', 'auto'));

-- Students with their subjects and teachers, for approving accounts in pgAdmin:
-- open the users table and change status to 'approved'.
DROP VIEW IF EXISTS student_accounts;
CREATE VIEW student_accounts AS
SELECT s.id, s.username, s.name, s.status, s.grade, s.class_name,
       string_agg(sub.name, ', ' ORDER BY ss.position, sub.name) AS subject,
       string_agg(DISTINCT t.name, ', ') AS teacher, s.created_at
FROM users s
LEFT JOIN student_subjects ss ON ss.student_id = s.id
LEFT JOIN subjects sub ON sub.id = ss.subject_id
LEFT JOIN users t ON t.id = ss.teacher_id
WHERE s.role = 'student'
GROUP BY s.id;

-- Mock exams: an assignment of kind 'mock' is sat like the real exam. It is timed, shows no mark scheme and
-- no marking while it runs, and the teacher marks it (the AI suggests a mark first) and then releases the results.
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'practice';
DO $$ BEGIN
  ALTER TABLE assignments ADD CONSTRAINT assignments_kind_check CHECK (kind IN ('practice', 'mock'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS time_limit_min INTEGER CHECK (time_limit_min BETWEEN 5 AND 300);
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS results_released_at TIMESTAMPTZ;
-- When the student pressed Start (the clock runs from here) and the teacher's overall comment.
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS teacher_comment TEXT NOT NULL DEFAULT '';
-- Homework with a timer and mock exams: how often the student left the page while the clock was running, and when last. They can go on;
-- the teacher sees it and decides. disqualified_at: the teacher stopped the work.
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS disqualified_at TIMESTAMPTZ;
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS left_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS left_at TIMESTAMPTZ;
-- NOT USED ANY MORE (leaving the page is not watched since January 2027); only old rows have values.
-- Also noted: trying to copy a question or paste a text from elsewhere. left_at is the last time of either.
-- left_decided_at: the teacher looked and let the student go on, so the message is gone until it happens again.
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS copy_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assignment_students ADD COLUMN IF NOT EXISTS left_decided_at TIMESTAMPTZ;

-- A student's answer to one mock-exam question, the AI's suggested mark, and the teacher's mark.
-- On release, every marked answer is also written to attempts, so it counts in the student's progress.
CREATE TABLE IF NOT EXISTS mock_answers (
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  student_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_id   TEXT NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  answer        TEXT NOT NULL DEFAULT '',
  saved_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ai_mark       INTEGER,
  ai_ticked     INTEGER[],
  ai_error      TEXT,
  mark          INTEGER,
  ticked        INTEGER[] NOT NULL DEFAULT '{}',
  comment       TEXT NOT NULL DEFAULT '',
  marked_at     TIMESTAMPTZ,
  PRIMARY KEY (assignment_id, student_id, question_id)
);
-- Mock-exam marks released by a teacher are saved as attempts marked by 'teacher'.
ALTER TABLE attempts DROP CONSTRAINT IF EXISTS attempts_marked_by_check;
ALTER TABLE attempts ADD CONSTRAINT attempts_marked_by_check CHECK (marked_by IN ('self', 'ai', 'auto', 'teacher', 'waiting'));

-- AI feedback: every answer the AI marks gets a note for the teacher (what was right and wrong, with the mark
-- scheme in mind) and a hint for the student that never gives the answer away.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS ai_feedback TEXT;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS ai_hint TEXT;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS feedback_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS attempts_ai_feedback_idx ON attempts (created_at DESC) WHERE ai_feedback IS NOT NULL;
ALTER TABLE mock_answers ADD COLUMN IF NOT EXISTS ai_feedback TEXT;
-- Homework checked by the teacher: their comment, when they checked the answer, and the mark it had before.
-- awarded holds the teacher's mark from then on, so every score and report uses it.
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS teacher_comment TEXT NOT NULL DEFAULT '';
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS first_mark INTEGER;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS first_marked_by TEXT;
-- Homework is never marked by the student. 'waiting' = handed over but not marked yet: the AI could not answer (it is tried
-- again), or it is drawn on paper and the teacher marks it. awarded is 0 until then, so the score views leave it out.
-- Who checks the handed-in homework: NULL = the teacher is asked, 'teacher' = they check it, 'ai' = the AI's marks are enough.
ALTER TABLE assignments ADD COLUMN IF NOT EXISTS review TEXT CHECK (review IN ('teacher', 'ai'));
UPDATE assignments a SET review = 'teacher'
 WHERE review IS NULL AND EXISTS (SELECT 1 FROM attempts t WHERE t.assignment_id = a.id AND t.checked_at IS NOT NULL);
-- A student's score for a question is their FIRST try. Later tries are kept but never change it: the answer is shown
-- after the first one. Everything that shows a score reads one of these two views.
CREATE OR REPLACE VIEW first_attempts AS
SELECT DISTINCT ON (user_id, question_id) *
FROM attempts
WHERE marked_by <> 'waiting'
ORDER BY user_id, question_id, created_at, id;
CREATE OR REPLACE VIEW first_assignment_attempts AS
SELECT DISTINCT ON (assignment_id, user_id, question_id) *
FROM attempts
WHERE assignment_id IS NOT NULL
ORDER BY assignment_id, user_id, question_id, created_at, id;
-- The most recent try, to choose what to practise next.
CREATE OR REPLACE VIEW latest_attempts AS
SELECT DISTINCT ON (user_id, question_id) *
FROM attempts
WHERE marked_by <> 'waiting'
ORDER BY user_id, question_id, created_at DESC, id DESC;

-- Classes: the list students choose from at sign-up and that staff move students between.
-- users.class_name holds the class name (as before, so teacher views, the leaderboard and assignments keep
-- grouping by it); renaming a class here also renames it on its students. grade is optional: when set, only
-- students of that grade can join. teacher_id is who looks after the class: a teacher manages only their own
-- classes, admins manage all of them.
CREATE TABLE IF NOT EXISTS classes (
  id         SERIAL PRIMARY KEY,
  name       TEXT NOT NULL,
  grade      INTEGER,
  teacher_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE classes DROP CONSTRAINT IF EXISTS classes_grade_check;
ALTER TABLE classes ADD CONSTRAINT classes_grade_check CHECK (grade BETWEEN 4 AND 12);
-- A class made by a teacher is for one of their subjects and has a number of places. Two subjects can each
-- have their own "11A". Older classes have no subject or limit.
ALTER TABLE classes ADD COLUMN IF NOT EXISTS subject_id INTEGER REFERENCES subjects(id) ON DELETE CASCADE;
ALTER TABLE classes ADD COLUMN IF NOT EXISTS capacity INTEGER CHECK (capacity BETWEEN 1 AND 100);
DROP INDEX IF EXISTS classes_name_idx;
CREATE UNIQUE INDEX IF NOT EXISTS classes_name_subject_idx ON classes (lower(name), coalesce(subject_id, 0));
-- Classes students typed in before the list existed, e.g. 9A, with the grade taken from the start of the name.
INSERT INTO classes (name, grade)
SELECT DISTINCT ON (lower(class_name)) class_name, substring(class_name FROM '^([4-9]|10|11|12)(?!\d)')::int
  FROM users WHERE role = 'student' AND class_name <> ''
   AND NOT EXISTS (SELECT 1 FROM classes c WHERE lower(c.name) = lower(users.class_name))
 ORDER BY lower(class_name), class_name
ON CONFLICT DO NOTHING;

-- Student IDs: every approved student has one, set by their teacher (or picked by the site), and logs in with
-- it and their password. It is unique ignoring case and never equal to someone else's login name.
ALTER TABLE users ADD COLUMN IF NOT EXISTS student_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_student_id_idx ON users (lower(student_id)) WHERE student_id IS NOT NULL;
-- Approved students from before IDs existed get a random 6-digit one.
DO $$
DECLARE s RECORD; candidate TEXT;
BEGIN
  FOR s IN SELECT id FROM users WHERE role = 'student' AND status = 'approved' AND student_id IS NULL LOOP
    LOOP
      candidate := (100000 + floor(random() * 900000))::int::text;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM users WHERE lower(student_id) = candidate OR lower(username) = candidate);
    END LOOP;
    UPDATE users SET student_id = candidate WHERE id = s.id;
  END LOOP;
END $$;

-- Revision notes: one note per topic of a subject. chapter uses the same numbers as chapters.number of the
-- subject's papers (0 is a general "exam skills" note), so a note can link to the questions on its topic.
-- A note edited by a teacher (updated_by set) is never overwritten when the seed script is run again.
CREATE TABLE IF NOT EXISTS notes (
  id         SERIAL PRIMARY KEY,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  chapter    INTEGER NOT NULL CHECK (chapter >= 0),
  code       TEXT NOT NULL DEFAULT '',
  title      TEXT NOT NULL,
  summary    TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (subject_id, chapter)
);

-- Speeds up "latest attempt per question" lookups that every topic and question list does.
CREATE INDEX IF NOT EXISTS attempts_user_created_idx ON attempts (user_id, created_at DESC);

-- Flashcards: a question on the front and the answer on the back, per topic. Each student's progress uses
-- Leitner boxes: a right answer moves a card up a box (it comes back later), a wrong one sends it back to box 1.
CREATE TABLE IF NOT EXISTS cards (
  id         SERIAL PRIMARY KEY,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  chapter    INTEGER NOT NULL CHECK (chapter >= 0),
  front      TEXT NOT NULL,
  back       TEXT NOT NULL,
  UNIQUE (subject_id, chapter, front)
);
CREATE TABLE IF NOT EXISTS card_progress (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id     INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  box         INTEGER NOT NULL DEFAULT 1 CHECK (box BETWEEN 1 AND 5),
  due_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, card_id)
);
CREATE INDEX IF NOT EXISTS card_progress_due_idx ON card_progress (user_id, due_at);

-- Goes up when a password changes, so logins made with the old password stop working.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;

-- Recent login tries per account, to pause password guessing (see src/security.js). A successful login clears them.
CREATE TABLE IF NOT EXISTS login_attempts (
  key          TEXT PRIMARY KEY,
  tries        INTEGER NOT NULL,
  last_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ
);

-- The class a student joined for each subject.
ALTER TABLE student_subjects ADD COLUMN IF NOT EXISTS class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL;

-- "Sign in with Google": the Google account a user connected from their own account page. Accounts are never
-- matched by email address, because emails on this site are typed in and not checked.
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_sub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_idx ON users (google_sub) WHERE google_sub IS NOT NULL;

-- Class chat: one shared room per school class (all classes with the same name and grade; the class of a message is its
-- subject tag), read and looked after by the class's teachers. It is closed until a teacher opens it. Removed messages are hidden from students but kept, so the teacher has a record.
ALTER TABLE classes ADD COLUMN IF NOT EXISTS chat_open BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS class_messages (
  id          SERIAL PRIMARY KEY,
  class_id    INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  by_teacher  BOOLEAN NOT NULL DEFAULT false,
  body        TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  removed_at  TIMESTAMPTZ,
  removed_by_teacher BOOLEAN NOT NULL DEFAULT false,
  reviewed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS class_messages_class_idx ON class_messages (class_id, id DESC);
CREATE INDEX IF NOT EXISTS class_messages_user_idx ON class_messages (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS class_message_reports (
  message_id INTEGER NOT NULL REFERENCES class_messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
-- A message can answer another one, and the teacher can pin one message at the top of the chat.
ALTER TABLE class_messages ADD COLUMN IF NOT EXISTS reply_to INTEGER;
ALTER TABLE class_messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS class_chat_mutes (
  class_id   INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, user_id)
);
-- Reactions in the class chat: one for each person and message. Which emojis there are is in src/routes/chat.js.
CREATE TABLE IF NOT EXISTS class_message_reactions (
  message_id INTEGER NOT NULL REFERENCES class_messages(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
CREATE TABLE IF NOT EXISTS class_chat_reads (
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_id  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (class_id, user_id)
);

-- Students on the school's list log in with their name and school ID (DIS number), without a password. Only
-- accounts made by staff have this; students who signed up themselves keep using their password.
ALTER TABLE users ADD COLUMN IF NOT EXISTS id_login BOOLEAN NOT NULL DEFAULT false;

-- The 4-digit PIN a student on the school's list chooses at their first login, asked for with their name and ID
-- from then on. Kept only as a hash. Empty: not chosen yet, or cleared by a teacher because it was forgotten.
ALTER TABLE users ADD COLUMN IF NOT EXISTS pin_hash TEXT;

-- Telegram bot: people write what they would like changed on the website, and the super admin approves or rejects it
-- (src/telegram.js). One row: the bot's token (encrypted), and the Telegram chat of the person who approves.
CREATE TABLE IF NOT EXISTS telegram_bot (
  id           INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  token_enc    TEXT NOT NULL,
  username     TEXT NOT NULL,
  owner_chat   BIGINT,
  link_hash    TEXT,              -- the one-time code that connects the approver's Telegram
  link_expires TIMESTAMPTZ,
  next_update  BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS change_requests (
  id         SERIAL PRIMARY KEY,
  update_id  BIGINT NOT NULL,
  chat_id    BIGINT NOT NULL,
  sender     TEXT NOT NULL DEFAULT '',
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'approved', 'rejected', 'done')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  UNIQUE (chat_id, update_id)
);
ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS card_id BIGINT; -- the approver's Telegram message about it
ALTER TABLE change_requests ADD COLUMN IF NOT EXISTS question TEXT;  -- asked by the approver, not answered yet
ALTER TABLE change_requests DROP CONSTRAINT IF EXISTS change_requests_status_check;
ALTER TABLE change_requests ADD CONSTRAINT change_requests_status_check CHECK (status IN ('new', 'approved', 'rejected', 'done', 'cancelled'));
CREATE INDEX IF NOT EXISTS change_requests_status ON change_requests (status, id DESC);
-- Pictures sent with a request. request_id is empty while the person still has to write what the picture is about.
CREATE TABLE IF NOT EXISTS change_request_pictures (
  id          SERIAL PRIMARY KEY,
  request_id  INTEGER REFERENCES change_requests(id) ON DELETE CASCADE,
  chat_id     BIGINT NOT NULL,
  update_id   BIGINT NOT NULL,
  media_group TEXT,                -- pictures sent together in Telegram
  file_id     TEXT NOT NULL,       -- Telegram's name for it, to show it again there
  kind        TEXT NOT NULL CHECK (kind IN ('photo', 'document')),
  media       TEXT NOT NULL,
  image       BYTEA NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (chat_id, update_id)
);
-- Videos are kept in the same list, but stay with Telegram (image is empty): the server fetches one when it is watched.
ALTER TABLE change_request_pictures ALTER COLUMN image DROP NOT NULL;
ALTER TABLE change_request_pictures DROP CONSTRAINT IF EXISTS change_request_pictures_kind_check;
ALTER TABLE change_request_pictures ADD CONSTRAINT change_request_pictures_kind_check CHECK (kind IN ('photo', 'document', 'video', 'animation', 'video_note'));
-- Other developers, who also get each request with its pictures and videos in Telegram. chat_id is empty until they open their link.
CREATE TABLE IF NOT EXISTS telegram_developers (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  chat_id      BIGINT UNIQUE,
  link_hash    TEXT,
  link_expires TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS change_request_pictures_request ON change_request_pictures (request_id);
CREATE TABLE IF NOT EXISTS telegram_blocked (
  chat_id    BIGINT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- AI services: their keys (encrypted), how much they were used each month, and the explanations of multiple-choice
-- options, which are written once for each question. "why" is NULL when the AI could not explain the question.
CREATE TABLE IF NOT EXISTS ai_keys (
  provider TEXT PRIMARY KEY,
  key_enc  TEXT NOT NULL,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ai_usage (
  month      DATE NOT NULL,
  provider   TEXT NOT NULL,
  calls      INTEGER NOT NULL DEFAULT 0,
  tokens_in  BIGINT NOT NULL DEFAULT 0,
  tokens_out BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (month, provider)
);
CREATE TABLE IF NOT EXISTS choice_explanations (
  question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  hash        TEXT NOT NULL,
  why         JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Logins (src/sessions.js). Only the SHA-256 of a login token is kept, so a copy of this table cannot be used to log in.
-- token_version is the account's at the time of login: when the account's goes up, every older login ends.
CREATE TABLE IF NOT EXISTS user_sessions (
  id            BIGSERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL UNIQUE,
  token_version INTEGER NOT NULL,
  device        TEXT NOT NULL DEFAULT '',
  shared        BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions (user_id);

-- What happened to an account's security, for its owner to see. No network addresses. Kept for 90 days.
CREATE TABLE IF NOT EXISTS security_events (
  id       BIGSERIAL PRIMARY KEY,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind     TEXT NOT NULL,
  device   TEXT NOT NULL DEFAULT '',
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS security_events_user_idx ON security_events (user_id, id DESC);

-- Two-step login for staff (src/twoStep.js): the app's key encrypted, the last code used, and hashed backup codes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_pending TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last BIGINT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS backup_codes TEXT[] NOT NULL DEFAULT '{}';

-- Questions a teacher made from their own file (src/routes/uploads.js). Once approved they are ordinary questions, kept in
-- one hidden paper per subject, so homework, mock exams and marking work as usual, while the question bank, the
-- competition and the public pages leave them out.
ALTER TABLE papers ADD COLUMN IF NOT EXISTS hidden BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS uploads (
  id          SERIAL PRIMARY KEY,
  teacher_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id  INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  -- new: pictures are being sent; reading: the AI works on it; review: the teacher checks; ready: approved; failed: see error
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reading', 'review', 'ready', 'failed')),
  error       TEXT NOT NULL DEFAULT '',
  words       JSONB NOT NULL DEFAULT '{}',  -- the text of the file { q, a }, until the questions are approved
  draft       JSONB NOT NULL DEFAULT '[]',  -- the questions as the teacher sees them
  note        TEXT NOT NULL DEFAULT '',     -- what the AI wants to tell the teacher about the file
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reading_at  TIMESTAMPTZ,
  approved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS uploads_teacher_idx ON uploads (teacher_id, id DESC);
-- The pages as pictures: q = the question file, a = the mark scheme file. Students can only ever get q pages.
CREATE TABLE IF NOT EXISTS upload_pages (
  upload_id INTEGER NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  part      TEXT NOT NULL CHECK (part IN ('q', 'a')),
  number    INTEGER NOT NULL,
  media     TEXT NOT NULL,
  image     BYTEA NOT NULL,
  PRIMARY KEY (upload_id, part, number)
);

-- The key that only reads the approved website requests (routes/requests.js): at most one, kept as a hash.
CREATE TABLE IF NOT EXISTS request_key (
  id         INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key_hash   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  used_at    TIMESTAMPTZ
);
-- When the person last opened the bell: newer notifications count as unread.
ALTER TABLE users ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;

-- A teacher's first login: a code that works once and lets them choose their own password. Only a keyed hash is kept.
ALTER TABLE users ADD COLUMN IF NOT EXISTS first_code_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS first_code_until TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS users_first_code_idx ON users (first_code_hash) WHERE first_code_hash IS NOT NULL;

-- Revision notes uploaded by students and teachers (src/routes/noteUploads.js): photos, a PDF or a Word file. The AI splits
-- them by topic, the writer checks that, and a teacher of the subject approves before anybody else sees them.
CREATE TABLE IF NOT EXISTS note_uploads (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject_id  INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  -- new: pages are being sent; reading: the AI works on it; review: the writer checks; waiting: sent to the teacher;
  -- ready: approved and on the topic pages; failed: see error
  status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reading', 'review', 'waiting', 'ready', 'failed')),
  error       TEXT NOT NULL DEFAULT '',
  words       TEXT NOT NULL DEFAULT '',     -- the text of a PDF or Word file, until the notes are approved
  parts       JSONB NOT NULL DEFAULT '[]',  -- one for each topic: { key, chapter, title, body, pages, drawings, check }
  note        TEXT NOT NULL DEFAULT '',     -- what the AI wants to say about the whole file
  comment     TEXT NOT NULL DEFAULT '',     -- why the teacher sent the notes back
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reading_at  TIMESTAMPTZ,
  sent_at     TIMESTAMPTZ,
  decided_at  TIMESTAMPTZ,
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS note_uploads_user_idx ON note_uploads (user_id, id DESC);
CREATE INDEX IF NOT EXISTS note_uploads_waiting_idx ON note_uploads (subject_id) WHERE status = 'waiting';
CREATE TABLE IF NOT EXISTS note_upload_pages (
  upload_id INTEGER NOT NULL REFERENCES note_uploads(id) ON DELETE CASCADE,
  number    INTEGER NOT NULL,
  media     TEXT NOT NULL,
  image     BYTEA NOT NULL,
  PRIMARY KEY (upload_id, number)
);
-- The approved parts, shown under the topic's own note. pages: the pictures that readers of the topic may open.
CREATE TABLE IF NOT EXISTS class_notes (
  id         SERIAL PRIMARY KEY,
  upload_id  INTEGER NOT NULL REFERENCES note_uploads(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  chapter    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  drawings   JSONB NOT NULL DEFAULT '[]',
  pages      INTEGER[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS class_notes_topic_idx ON class_notes (subject_id, chapter);

-- Profile pictures: a small square JPEG (the browser makes it, about 5 KB), one for each account.
CREATE TABLE IF NOT EXISTS profile_pictures (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  image      BYTEA NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A private study group of teachers who prepare for an exam themselves (routes/physicsGroup.js). The plan, its notes and
-- its flashcards are files (seed/study); here is who is in it and how far each member has got. item and card are keys
-- from those files.
CREATE TABLE IF NOT EXISTS study_group_members (
  user_id   INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lead      BOOLEAN NOT NULL DEFAULT false,      -- adds and removes members
  last_read INTEGER NOT NULL DEFAULT 0,          -- the newest message this member has seen
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS study_group_done (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item    TEXT NOT NULL,
  part    TEXT NOT NULL,
  done_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item, part)
);
CREATE TABLE IF NOT EXISTS study_group_moves (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item    TEXT NOT NULL,
  day     DATE NOT NULL,
  PRIMARY KEY (user_id, item)
);
CREATE TABLE IF NOT EXISTS study_group_cards (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card    TEXT NOT NULL,
  box     INTEGER NOT NULL DEFAULT 1,
  due_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, card)
);
CREATE TABLE IF NOT EXISTS study_group_messages (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Duels of the competition (src/duels.js): two students answer the same questions. Their answers are ordinary attempts.
-- result: challenger, opponent, draw, void (nobody came) or declined. Ratings and leagues are not stored: they are
-- worked out from the answers and these results (src/arena.js).
CREATE TABLE IF NOT EXISTS duels (
  id                 SERIAL PRIMARY KEY,
  subject_id         INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  challenger_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opponent_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  questions          TEXT[] NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  challenger_started TIMESTAMPTZ,
  opponent_started   TIMESTAMPTZ,
  settled_at         TIMESTAMPTZ,
  result             TEXT,
  challenger_score   INTEGER,
  opponent_score     INTEGER
);
CREATE INDEX IF NOT EXISTS duels_challenger_idx ON duels (challenger_id, created_at);
CREATE INDEX IF NOT EXISTS duels_opponent_idx ON duels (opponent_id, created_at);

-- Pictures of drawn answers that still wait for the AI (src/drawing.js). Deleted as soon as the answer is marked.
CREATE TABLE IF NOT EXISTS drawing_pictures (
  key        TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  image      BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The live quiz (src/quiz.js): a teacher's questions, one game with a class, who plays and what they chose.
-- questions: [{ text, options, right, seconds, why }]. A game keeps its own shuffled copy, so a later edit changes nothing.
CREATE TABLE IF NOT EXISTS quizzes (
  id         SERIAL PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  questions  JSONB NOT NULL DEFAULT '[]',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quizzes_teacher_idx ON quizzes (teacher_id);
CREATE TABLE IF NOT EXISTS quiz_games (
  id         SERIAL PRIMARY KEY,
  quiz_id    INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
  teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_name TEXT NOT NULL,
  title      TEXT NOT NULL,
  questions  JSONB NOT NULL,
  speed      BOOLEAN NOT NULL DEFAULT true,
  state      TEXT NOT NULL DEFAULT 'lobby' CHECK (state IN ('lobby', 'question', 'reveal', 'over')),
  current    INTEGER NOT NULL DEFAULT 0,
  opens_at   TIMESTAMPTZ,
  closes_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quiz_games_teacher_idx ON quiz_games (teacher_id, created_at);
CREATE INDEX IF NOT EXISTS quiz_games_open_idx ON quiz_games (created_at) WHERE state <> 'over';
CREATE TABLE IF NOT EXISTS quiz_players (
  game_id    INTEGER NOT NULL REFERENCES quiz_games(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (game_id, student_id)
);
CREATE TABLE IF NOT EXISTS quiz_answers (
  game_id    INTEGER NOT NULL REFERENCES quiz_games(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question   INTEGER NOT NULL,
  choice     INTEGER NOT NULL,
  correct    BOOLEAN NOT NULL,
  points     INTEGER NOT NULL,
  ms         INTEGER NOT NULL,
  PRIMARY KEY (game_id, student_id, question)
);

-- The official test of a class (src/classTest.js). questions: a copy of the quiz. cancelled: questions that count for nobody.
-- layout: the order in which this student sees the questions and answers. extra: seconds more than the class.
CREATE TABLE IF NOT EXISTS class_tests (
  id         SERIAL PRIMARY KEY,
  quiz_id    INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
  teacher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  class_name TEXT NOT NULL,
  title      TEXT NOT NULL,
  questions  JSONB NOT NULL,
  minutes    INTEGER NOT NULL,
  state      TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'running', 'over')),
  cancelled  INTEGER[] NOT NULL DEFAULT '{}',
  starts_at  TIMESTAMPTZ,
  ends_at    TIMESTAMPTZ,
  shared_at  TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS class_tests_teacher_idx ON class_tests (teacher_id);
CREATE INDEX IF NOT EXISTS class_tests_open_idx ON class_tests (created_at) WHERE state <> 'over';
CREATE TABLE IF NOT EXISTS class_test_papers (
  test_id      INTEGER NOT NULL REFERENCES class_tests(id) ON DELETE CASCADE,
  student_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  layout       JSONB NOT NULL,
  device       TEXT NOT NULL,
  extra        INTEGER NOT NULL DEFAULT 0,
  joined_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_at TIMESTAMPTZ,
  seen_at      TIMESTAMPTZ,
  PRIMARY KEY (test_id, student_id)
);
CREATE INDEX IF NOT EXISTS class_test_papers_student_idx ON class_test_papers (student_id);
CREATE TABLE IF NOT EXISTS class_test_answers (
  test_id    INTEGER NOT NULL,
  student_id INTEGER NOT NULL,
  question   INTEGER NOT NULL,
  choice     INTEGER NOT NULL,
  PRIMARY KEY (test_id, student_id, question),
  FOREIGN KEY (test_id, student_id) REFERENCES class_test_papers (test_id, student_id) ON DELETE CASCADE
);

-- The pages of the class's book on a topic, written once by a teacher. Students see them next to what they should revise.
CREATE TABLE IF NOT EXISTS topic_books (
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  chapter    INTEGER NOT NULL,
  pages      TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (subject_id, chapter)
);
