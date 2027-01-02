# Next Level backend · IGCSE 0478, 0610, 0620 and 0625, A Level 9618, 9701 and 9702

Express + PostgreSQL API for the Dombit International School past-paper practice site (Cambridge IGCSE Computer Science 0478, Biology 0610, Chemistry 0620 and Physics 0625, and AS & A Level Computer Science 9618, Chemistry 9701 and Physics 9702). The React website lives in the [Next-Level](https://github.com/Mamadaliyevamubina/Next-Level) repository.

**Students on the school list** log in with their full name and DIS number, and a 6-digit PIN they choose at the first login. A teacher or admin can reset a forgotten PIN. A super admin loads the list on the Admin page.

**Other students** sign up with a login name, choose their grade, class and one or more subjects (with the teacher for each), and wait until a teacher approves them. Grade 9 can only choose IGCSE subjects (syllabus codes starting with 0) and grades 10–12 only AS & A Level subjects (codes starting with 9).

**AI:** every written answer is marked against the official mark scheme. A free AI (Groq) marks questions of 1 or 2 marks that are answered in words or a short calculation and have no picture; Claude Sonnet 5.6 marks all the others, and also the simple ones when Groq is not sure, is at its free limit (100 requests a day for the whole school) or fails. Student answers never go to OpenRouter. An answer can hold a drawing made on the website's drawing board (`src/drawing.js`): its lines are saved in the answer text after `[drawing]`, and the website also sends a picture of it. Claude marks that picture; it is kept in `drawing_pictures` only while an answer waits for its mark. The first try is the score: nobody can change or delete it. After it the student sees the mark, what was good, what to improve, a next step and the mark scheme, and may try again for practice. The answer stays hidden while the question is in an assignment or mock exam the student still has to do. The teacher gets the full feedback (`attempts.marked_by = 'ai'`). Multiple choice is marked with the official key (`'auto'`), and the AI explains the options: a free one (Groq, then OpenRouter) when the words of the question are enough, and Claude with the picture when there is a table or diagram or the free AI cannot explain it (at most 300 questions a day). Each explanation is written once for a question and kept in `choice_explanations`; only the question is sent for that, nothing about the student. The super admin pastes the keys on the "AI settings" page (`/admin/ai`); they are saved encrypted (`src/aiKeys.js`). Without a Claude key, or when its credit is used up, students mark themselves. One account can check 40 answers in 10 minutes and 80 a day. Do not add Google Gemini: its terms do not allow apps that people under 18 are likely to use. Every account, answer, mark and bookmark is stored in a PostgreSQL database that you can open in pgAdmin.

```
src/index.js      Starts the server and connects the routes
src/routes/       One file per part of the API (auth, teacher, admin, practice, chat …)
src/              Shared code: database, login checks, AI marking, saving answers, statistics
db/schema.sql     Tables and views. Runs by itself at every start, and is safe to run again
scripts/          Commands you run yourself (see package.json); shared code in scripts/lib/
seed/             Question banks loaded by db:setup, and the revision notes and flashcards
test/             Checks against a local test database
tools/            A pretend AI for testing
```

**Publishing:** merging into `main` updates the live server by itself (Coolify). Never put student names, DIS numbers or passwords in this repository: it is public.

## Full app

```
Next-Level/client/   React app (Vite)              → http://localhost:5173
this repo            Express API + PostgreSQL      → http://localhost:4000
```

On this computer both are on the Desktop: `~/Desktop/9618-practice` (the Next-Level frontend) and `~/Desktop/next-level-backend` (this API). Run `npm run dev` here first, then `npm run dev` in `9618-practice/client`; the frontend forwards `/api` to `http://localhost:4000` (see [Connecting the frontend](#connecting-the-frontend)).

## Roles

| Role | Can do |
|---|---|
| `super_admin` | Everything. The only role that can create, promote, edit, block or delete **admins** (and other super admins), and the only role that can permanently delete accounts. The first one is made with `npm run create-user -- --role super_admin …` |
| `admin` | See every account, every student's progress and every teacher's assignments. Create teachers and students, approve/block them, edit them, reset their passwords, move students to another teacher, switch someone between student and teacher. **Cannot** touch admin or super admin accounts, give anyone admin rights, or delete accounts (block them instead) |
| `teacher` | See only the students who chose them: approve sign-ups, view their performance, and create **assignments** (quizzes from the question bank) for individual students or whole classes, then see each student's answers, score and whether they handed it in |
| `student` | Their own profile and progress only. Practise questions from their course, and solve and hand in the assignments their teacher gave them |

Nobody can change their own role or status through the admin API, so a super admin can never lock themselves out.

### Security

- **Logins** (`src/sessions.js`): a login is a long random token. The database keeps only its SHA-256, so tokens cannot be forged, and a copy of the database cannot be used to log in. Logging out deletes the login on the server. Students stay logged in for 7 days (2 days without use), teachers for 7 days (12 hours without use), admins for 12 hours (2 hours without use), and anybody on a "shared computer" for 8 hours (1 hour without use).
- **Guessing** (`src/security.js`): after 5 wrong tries an account pauses for 1 minute, and the pause doubles with every further try, up to 1 hour for passwords and 8 hours for PINs. That is about 15 PIN tries a day. A teacher or admin setting a new password or PIN lifts it. Every place that asks for a password shares the same count. PINs have 6 digits (older ones with 4 still work), and easy ones and birthdays are refused. Passwords need 8+ characters, not only numbers, and not the person's name or a common password.
- **Two-step login** (`src/twoStep.js`): teachers and admins can turn on codes from an authenticator app under Account > Security, with 8 backup codes. A lost phone: an admin (for an admin, a super admin) sets a new password, which turns it off. On the server, `npm run create-user -- --username NAME --role ROLE --password NEW` does the same.
- **Harmful actions** (`requireConfirmed` in `src/auth.js`): deleting accounts, giving roles, setting staff passwords, copying the school's records, AI keys, the bot, and changing one's own email, login name or Google account need the password typed within the last 15 minutes.
- **Account > Security** lists the devices that are logged in and the last security events. Only browser and system names are kept, no network addresses, for 90 days.
- **Requests** are limited per account (300 a minute) and per network. The visitor's address is taken from Cloudflare's header only when the request came through Cloudflare.
- `node test/e2e-security.mjs` tries to break all of this on a local test server.

**Accounts:** students sign up themselves (pending until approved), teachers are created by an admin or super admin (or with the script), admins are appointed by a super admin. Each student has an Account page with profile, class details, appearance (light/dark, accent colour, text size, readable font, compact layout, reduced motion), study preferences (daily goal, main paper, streak) and security (change password, delete account).

**Teachers** see only the students who chose them: approve or block sign-ups, class averages, the topics the class finds hardest, and for each student their score by paper and chapter, weakest topics, 4-week activity and recent answers. An admin sees every student.

**Practice features:** all 12,884 questions by paper and chapter, search and filters (exam sitting, not tried, lost marks, full marks, saved), self-marking against the mark scheme points, history of every try, "practise next" (picks questions you have not tried or lost marks on), saved questions, and a dashboard with your score, weakest topics and daily streak.

## Question data

| Seed file | Paper | Question parts |
|---|---|---|
| `seed/alevel-paper1.json` | 9618 Paper 1 – Theory Fundamentals | 409 |
| `seed/alevel-paper2.json` | 9618 Paper 2 – Fundamental Problem-solving and Programming Skills | 463 |
| `seed/alevel-paper3.json` | 9618 Paper 3 – Advanced Theory | 373 |
| `seed/alevel-paper4.json` | 9618 Paper 4 – Practical (Python) | 242 |
| `seed/igcse-paper1.json` | IGCSE Paper 1 – Computer Systems (paper number 11) | 807 |
| `seed/igcse-paper2.json` | IGCSE Paper 2 – Algorithms, Programming and Logic (paper number 12) | 504 |
| `seed/chemistry-paper1.json` | IGCSE Chemistry Paper 1 – Multiple Choice, Core (paper number 21) | 1,000 |
| `seed/chemistry-paper2.json` | IGCSE Chemistry Paper 2 – Multiple Choice, Extended (paper number 22) | 1,000 |
| `seed/chemistry-paper3.json` | IGCSE Chemistry Paper 3 – Theory, Core (paper number 23) | 1,376 |
| `seed/chemistry-paper4.json` | IGCSE Chemistry Paper 4 – Theory, Extended (paper number 24) | 1,235 |
| `seed/chemistry-paper5.json` | IGCSE Chemistry Paper 5 – Practical Test (paper number 25) | 410 |
| `seed/chemistry-paper6.json` | IGCSE Chemistry Paper 6 – Alternative to Practical (paper number 26) | 542 |
| `seed/chemistry-alevel-paper1.json` | A Level Chemistry 9701 Paper 1 – Multiple Choice (AS) (paper number 41) | 999 |
| `seed/chemistry-alevel-paper2.json` | A Level Chemistry 9701 Paper 2 – AS Level Structured Questions (paper number 42) | 933 |
| `seed/chemistry-alevel-paper3.json` | A Level Chemistry 9701 Paper 3 – Advanced Practical Skills (AS) (paper number 43) | 615 |
| `seed/chemistry-alevel-paper4.json` | A Level Chemistry 9701 Paper 4 – A Level Structured Questions (paper number 44) | 1,425 |
| `seed/chemistry-alevel-paper5.json` | A Level Chemistry 9701 Paper 5 – Planning, Analysis and Evaluation (paper number 45) | 551 |
| `seed/biology-paper2.json` | IGCSE Biology 0610 Paper 2 – Multiple Choice, Extended (paper number 56) | 1000 |
| `seed/biology-paper4.json` | IGCSE Biology 0610 Paper 4 – Theory, Extended (paper number 57) | 829 |
| `seed/physics-paper2.json` | IGCSE Physics 0625 Paper 2 – Multiple Choice, Extended (paper number 32) | 839 |
| `seed/physics-paper4.json` | IGCSE Physics 0625 Paper 4 – Theory, Extended (paper number 34) | 857 |
| `seed/physics-alevel-paper1.json` | A Level Physics 9702 Paper 1 – Multiple Choice (AS) (paper number 35) | 840 |
| `seed/physics-alevel-paper2.json` | A Level Physics 9702 Paper 2 – AS Level Structured Questions (paper number 36) | 679 |
| `seed/physics-alevel-paper4.json` | A Level Physics 9702 Paper 4 – A Level Structured Questions (paper number 37) | 751 |
| `seed/maths-paper2.json` | IGCSE Mathematics 0580 Paper 2 – Short questions, Extended (paper number 82) | 753 |
| `seed/maths-paper4.json` | IGCSE Mathematics 0580 Paper 4 – Structured questions, Extended (paper number 84) | 989 |
| `seed/business-paper1.json` | AS Level Business 9609 Paper 1 (paper number 61) | 452 |
| `seed/business-paper2.json` | AS Level Business 9609 Paper 2, with case studies (paper number 62) | 467 |
| `seed/business-practice.json` | Business topic practice written by the school (paper number 63) | 41 |
| `seed/economics-paper1.json` | AS Level Economics 9708 Paper 1 – Multiple Choice (paper number 71) | 1,256 |
| `seed/economics-paper2.json` | AS Level Economics 9708 Paper 2 – Data Response and Essays (paper number 72) | 461 |

Every IGCSE and A Level Chemistry question comes from an official Cambridge (CAIE) question paper and its published mark scheme, Feb/March 2023 to May/June 2026. A Level Chemistry topics follow the 9701 syllabus (1–22 AS Level, 23–37 A Level). `db:setup` checks this before loading: it stops if a seed file contains a paper that is not a Cambridge paper of that syllabus.

**Calculations:** a question with an `answer_key` is checked by `src/numbers.js` before any AI: number (2 significant figures or more), unit and power of 10. A right answer gets full marks at once, without AI and without using the daily limit. When it is not right, the AI reads the working, and a wrong answer or unit never gets full marks. Students receive only the names of the boxes (`answer_boxes`), never the key.

Every file has the shape `{ items, papers, skipped, chapters }`.

The files are copies of `data/*.json` in the Next-Level repo, where they are built (`tools/igcse/`). Copy them again when they change, then rerun `npm run db:setup`.

### Examiner reports

`seed/examiner-reports.json` holds the Cambridge Principal Examiner Reports for every subject and session (37 reports, Feb/March 2023 to Oct/Nov 2025; the May/June 2026 reports were not yet available online): for each exam paper its key messages and general comments, and the examiners' comment on each question part (about 9,200 comments). `db:setup` loads them into the `examiner_reports` and `examiner_comments` tables, and `GET /api/questions/:id` returns them as `examiner` (`null` when there is no report). The file is built from the report PDFs with `tools/examiner/build-examiner.mjs` in the Next-Level repo.

Questions refer to images by path, e.g. `figures/igcse/x.jpg`. The images are not in this repo: the frontend serves them from its `public/figures/` folder.

## Setup

You need [Node.js](https://nodejs.org) 20+ and PostgreSQL (the installer from postgresql.org includes pgAdmin 4).

1. **Start PostgreSQL.** On a Mac with the postgresql.org installer it normally starts with the computer. Open pgAdmin and connect to *PostgreSQL 16* to check it is running.

2. **Configure the server.**
   ```bash
   cp .env.example .env
   ```
   Open `.env` and set:

   | Variable | Meaning |
   |---|---|
   | `DATABASE_URL` | Your PostgreSQL connection, with the `postgres` password you chose when installing |
   | `JWT_SECRET` | Any long random text, 32 characters or more. It protects the saved AI keys, the bot token and two-step login, so keep it secret |
   | `PORT` | Port the API listens on (default `4000`) |
   | `CORS_ORIGINS` | Comma-separated list of browser origins allowed to call the API (default `http://localhost:5173`) |

3. **Install and create the database.**
   ```bash
   npm install
   npm run db:setup
   ```
   This creates a `next_level` database if it does not exist, creates any missing tables and loads every question from `seed/`. It is safe to run again; it updates questions without touching student data.

4. **Start the API** (keep this terminal open):
   ```bash
   npm run dev       # restarts when you edit a file
   npm start         # for production
   ```
   Check it at http://localhost:4000/api/health.

5. **Create the teacher accounts** (students can only pick teachers that exist):
   ```bash
   npm run create-user -- --role teacher --username ms.karimova --name "Dilnoza Karimova" --password "choose-a-password" --subject 9618
   npm run create-user -- --role admin --username admin --name "School Admin" --password "choose-a-password"
   npm run create-user -- --role super_admin --username owner --name "Site Owner" --password "choose-a-password"
   ```
   Make at least one `super_admin` this way; after that, admins and teachers can be created in the app through `/api/admin/users`.
   For an IGCSE Computer Science teacher use `--subject 0478`, for IGCSE Chemistry `--subject 0620`, for A Level Chemistry `--subject 9701`; a teacher of several uses e.g. `--subject 9618,0478`. Running it with an existing login name turns that account into a teacher/admin instead. Subjects live in the `subjects` table; `9618`, `0478`, `0620` and `9701` are added by `db:setup`.

**Courses:** a student who chooses *Computer Science IGCSE (0478)* sees only IGCSE Papers 1 and 2; a *Chemistry IGCSE (0620)* student sees Chemistry Papers 1–6; a *Chemistry (9701)* student sees A Level Chemistry Papers 1–5; a *Computer Science (9618)* student sees Papers 1–4. Teachers see the papers of the subjects they teach, and the admin sees everything.

## Connecting the frontend

The React app calls the API at `/api/...` on its own origin.

- **Local development:** nothing to change. `client/vite.config.js` in Next-Level proxies `/api` to `http://localhost:4000` (or to `API_PROXY_TARGET` in `client/.env` if this API runs on another port). Start this API, then in Next-Level run `cd client && npm install && npm run dev` and open http://localhost:5173.
- **Production:** either serve the built frontend and this API behind one domain, with `/api` forwarded to this server (no CORS needed), or host them on different domains, add the frontend's origin to `CORS_ORIGINS`, and set `VITE_API_URL` in the frontend's `client/.env` to this server's full URL before building.

## Adding a whole class at once

Put teachers and students in a spreadsheet, save it as CSV, and import it. Each student is linked to their class, subject and teacher, and is approved straight away.

Start from `templates/users-template.csv`:

| Column | Teachers | Students |
|---|---|---|
| `role` | `teacher` | `student` (or leave empty) |
| `name` | Full name | Full name |
| `username` | Optional: made from the name if empty (`Aziz Karimov` → `aziz.karimov`) | Same |
| `email`, `password` | Optional: a random password is made for new accounts if empty | Same |
| `class` | – | e.g. `12A` |
| `subject` | Subjects they teach: `9618;0478` | One subject code: `9618`, `9701`, `0478` or `0620` |
| `teacher` | – | The teacher's login name or full name |

```bash
npm run import-users -- ~/Desktop/students.csv          # checks every row, saves nothing
npm run import-users -- ~/Desktop/students.csv --save   # adds / updates the accounts
```

- Nothing is saved if any row has a problem (unknown teacher, a teacher who does not teach that subject, missing class…); every problem is listed with its line number.
- Running the same file again updates people instead of adding them twice, so you can fix a class or move a student to another teacher by editing the sheet and importing it again.
- New login names and passwords go to `students-passwords.csv` next to your file (a new file each time, never overwritten). Hand them out, then delete the file. Password files are ignored by git.

## Approving students

New students start as **pending** and only see a "Waiting for your teacher" page. Approve them in either place:

- **In the app:** the teacher logs in, opens **My students** and presses **Approve** (or **Reject**).
- **In pgAdmin:** open the `users` table (View/Edit Data → All Rows), find the student by `username`, change `status` to `approved` and press **Save Data Changes** (F6). Use `rejected` to block someone. The change takes effect immediately.

The `student_accounts` view lists every student with their subject, teacher and class, which makes finding someone easier.

To make an account a teacher in pgAdmin instead of using the script, set `role` to `teacher` and add a row to `teacher_subjects` with their user id and the subject id.

## Viewing the data in pgAdmin

In pgAdmin open **Servers → PostgreSQL 16 → Databases → next_level → Schemas → public → Tables**. Right-click a table and choose **View/Edit Data → All Rows**.

| Table | What it holds |
|---|---|
| `papers`, `chapters`, `exam_papers` | Paper titles, chapter names and each past paper sitting. IGCSE Computer Science papers are numbers 11 and 12 (subject 0478); IGCSE Chemistry papers are 21–26 (subject 0620); IGCSE Biology papers are 56 and 57 (subject 0610); IGCSE Physics papers are 32 and 34 (subject 0625), A Level Physics papers 35–37 (subject 9702); IGCSE Mathematics papers are 82 and 84 (subject 0580); A Level Chemistry papers are 41–45 (subject 9701) |
| `questions` | Every question with its mark scheme (`criteria` is JSON). IGCSE ids start with `ig-`; `figures` / `answer_figures` list the images |
| `users` | Every account: `username` (login name), `role` (student/teacher/admin), `status` (pending/approved/rejected), `class_name`, `subject_id`, `teacher_id`, `settings` (JSON). Passwords are stored hashed, never as plain text |
| `subjects`, `teacher_subjects` | Subjects, and which teacher teaches which subject |
| `student_accounts` (view) | Students with their subject, teacher and class |
| `attempts` | Every answer a student has marked: the answer, ticked points and mark. `assignment_id` is set when the answer was given inside an assignment |
| `assignments`, `assignment_questions`, `assignment_students` | Quizzes teachers set, their questions in order, and which students got them (with `submitted_at`) |
| `first_assignment_attempts` (view) | The first try per student per question inside each assignment: the score |
| `bookmarks` | Questions each student has saved |
| `first_attempts` (view) | The first try per student per question: the score. Later tries never change it |
| `latest_attempts` (view) | Only the most recent try per student per question |

Example query (Tools → Query Tool):

```sql
SELECT u.name, q.paper, count(*) AS answered, sum(a.awarded) AS earned, sum(a.marks) AS available
FROM first_attempts a
JOIN users u ON u.id = a.user_id
JOIN questions q ON q.id = a.question_id
GROUP BY u.name, q.paper
ORDER BY u.name, q.paper;
```

## Notes and flashcards

Each subject can have a topic notes page per chapter and a set of flashcards. Notes are Markdown (`notes` table); flashcards are question and answer pairs reviewed with spaced repetition (`cards` and `card_progress` tables: boxes 1 to 5, knowing a card moves it up a box and it comes back after 1, 3, 7 and 21 days (boxes 2 to 5); not knowing it sends it back to box 1, to be seen again straight away). Students only see the notes and cards of their own subjects, and teachers can edit a note in the app (`PUT /api/notes/:subject/:chapter`).

The Business and Economics papers and all notes and cards (`seed/*-notes.json`, `seed/*-cards.json`), with the examiner reports for those two subjects, load by themselves: `src/content.js` runs at every start and loads only the files that changed. `npm run seed:content` does the same by hand. A note a teacher has edited in the app is never overwritten. The files are built in the Next-Level repo (`tools/as-papers`).

## API

All routes except `/api/catalog`, `/api/auth/register`, `/api/auth/login`, `/api/auth/options` and `/api/health` need an `Authorization: Bearer <token>` header. Practice routes also need an approved account.

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health` | Checks the API and the database connection |
| GET | `/api/catalog` | Public: courses with their papers, chapters and live question counts (the frontend's home page) |
| GET | `/api/auth/options` | Subjects and teachers for the sign-up form |
| POST | `/api/auth/register` | Student sign-up `{ name, username, email?, password, subject_id, teacher_id, class_name }` |
| POST | `/api/auth/login` | Log in with login name (or email) and password `{ username, password, shared?, code? }`, returns a token, or `{ next: 'code' }` for two-step login |
| POST | `/api/auth/logout` | Ends this login on the server |
| POST | `/api/auth/confirm` | Password again before a harmful action `{ password }` (after a 403 with `code: 'confirm'`) |
| POST | `/api/auth/student` | Student login `{ name, student_id, pin? or new_pin? with start_code }`; answers `{ next: 'pin' }` or `{ next: 'new_pin' }` when it needs one |
| GET | `/api/auth/me` | Current user, with subject, teacher and settings |
| PATCH | `/api/account/profile` | Change name, login name, email, class, subject or teacher (a new teacher means re-approval) |
| PATCH | `/api/account/settings` | Appearance and study settings |
| POST | `/api/account/password` | Change password `{ current, next }` |
| DELETE | `/api/account` | Delete own student account `{ password }` |
| GET | `/api/teacher/students` | Teacher: their students with scores per paper and recent activity |
| GET | `/api/teacher/overview` | Teacher: class summaries and hardest topics |
| GET | `/api/teacher/students/:id` | Teacher: one student in detail |
| POST | `/api/teacher/students/:id/status` | Teacher: approve / reject a student `{ status }` |
| GET | `/api/teacher/assignments` | Teacher: their assignments with counts (admins see all) |
| POST | `/api/teacher/assignments` | Teacher: create `{ title, instructions?, due_at?, kind?, time_limit_min?, question_ids, student_ids?, class_names? }` |
| GET | `/api/teacher/assignments/:id` | Teacher: questions and each student's score and submission |
| PATCH | `/api/teacher/assignments/:id` | Teacher: change `{ title?, instructions?, due_at?, time_limit_min?, question_ids?, add_student_ids?, add_class_names?, remove_student_ids? }` |
| POST | `/api/teacher/assignments/:id/students/:studentId/reopen` | Teacher: let a student change a handed-in assignment. `can_reopen` in the assignments of `/api/teacher/students/:id` and `/api/teacher/statistics/students/:id` says where the button belongs |
| GET | `/api/teacher/assignments/:id/students/:studentId/check` | Teacher: one student's homework answers with the mark schemes |
| PUT | `/api/teacher/assignments/:id/students/:studentId/check/:questionId` | Teacher: mark one homework answer `{ mark, ticked?, comment? }` |
| POST | `/api/teacher/assignments/:id/students/:studentId/check-all` | Teacher: agree with every mark not checked yet |
| DELETE | `/api/teacher/assignments/:id` | Teacher: delete an assignment |
| GET | `/api/assignments` | Student: my assignments with progress |
| GET | `/api/assignments/:id` | Student: the questions and my first try at each, with the mark scheme after that try |
| POST | `/api/assignments/:id/questions/:questionId/check` | Student: answer `{ answer }`. The AI marks it, never the student; if it cannot, or the answer is a drawing, it is saved as `waiting` |
| PUT | `/api/teacher/assignments/:id/review` | Teacher: who checks the handed-in work, `{ by: 'teacher' or 'ai' }` |
| POST | `/api/assignments/:id/start` | Student: start the clock of a mock exam or of homework with a time limit; the work is handed in when time is up |
| GET | `/api/profiles/me`, `/api/profiles/:id`, `/api/profiles/gain/:attempt` | A student's profile: points, level, days in a row, calendar and badges (`src/learning.js` has the rules: only first tries marked by the site, the AI or a teacher, and mistakes put right on a later day) |
| PUT/DELETE | `/api/profiles/picture` | My profile picture (JPEG up to 25 KB); teachers may `DELETE /api/profiles/:id/picture` |
| GET | `/api/profiles/pictures?ids=1,2` | Several pictures in one request |
| POST/GET | `/api/profiles/here`, `/api/profiles/online` | "I am here" from each open page (kept in memory only), and who is online or solving |
| GET | `/api/leaderboard?by=solved\|accuracy`, `/api/leaderboard/students/:id` | The competition (accuracy needs 10 answers); teachers open one student by subject |
| GET | `/api/teacher/statistics`, `/class?name=&subject=`, `/students/:id` | Teacher: average and correct answers by class, by student, by assignment (first tries only). `/class` also has every topic, kind of question, homework and the last 14 days for each student (`src/classStats.js`); `/students/:id?subject=` adds the questions still wrong |
| PUT | `/api/teacher/statistics/book` | Teacher: `{ subject, chapter, pages }`, where a topic is in the class's book. Empty takes it away |
| GET | `/api/next-steps` | Student: the weakest topics with what there is to revise them (`notes`, `cards`, `book`, the mistakes to do again), and the time and result of fast and careful answers. The rules are in `src/nextSteps.js` |
| GET, POST | `/api/notifications`, `/seen` | The messages under the bell, newest first; `/seen` marks them as read |
| GET | `/api/teacher/news` | Teacher: first place this week, homework of the last day, students who left timed homework, sign-ups waiting |
| POST | `/api/assignments/:id/submit` | Student: hand it in (answers lock until the teacher reopens it) |
| GET | `/api/account/security` | Devices that are logged in, recent security events, two-step login |
| DELETE | `/api/account/sessions`, `/:id` | Log out all other devices, or one |
| POST | `/api/account/two-step`, `/on`, `/off` | Staff: set up two-step login |
| POST | `/api/account/pin` | Student: change own PIN `{ current, next }` |
| DELETE | `/api/teacher/students/:id/pin` | Teacher: reset a forgotten PIN; answers the student's start code, shown once |
| POST | `/api/teacher/start-codes` | Teacher: new start codes `{ class_name }` for students without a PIN. They work once, for 30 days |
| GET, POST | `/api/admin/first-logins`, `/api/admin/users/:id/first-code` | Admin: teachers and their first login; make a code that works once, for 14 days |
| POST | `/api/auth/first` | Teacher's first login: `{ code }` tells who it is for, `{ code, password }` saves the password and logs in |
| GET, POST | `/api/admin/roster` | Super admin: replace every account with the school list |
| POST | `/api/admin/roster/teacher` | Super admin: give whole classes a teacher for one more subject |
| POST | `/api/admin/roster/classes` | Super admin: add classes of grades 4 to 8 with their students, Computer Science only. Adds all or nothing |
| GET, PATCH | `/api/admin/requests` | Super admin: website requests from the Telegram bot; approve, reject, mark as done |
| POST, DELETE | `/api/admin/requests/key` | Super admin: make the reading key (shown once, only its hash is stored) or delete it |
| GET | `/api/approved-requests` | With the reading key as Bearer token: the approved requests still to build, without their senders. Their pictures: `/api/approved-requests/pictures/:id` |
| POST, DELETE | `/api/admin/requests/developers` | Super admin: other developers who get each request in Telegram too, with its pictures and videos, without buttons |
| PUT, DELETE, POST | `/api/admin/requests/bot`, `/link` | Super admin: connect the bot, and the Telegram account that approves |
| GET, PUT, DELETE | `/api/admin/ai`, `/:service` | Super admin: the AI services, their keys (never sent back) and this month's use |
| GET | `/api/admin/overview` | Admin: accounts by role and status, weekly activity, assignment counts |
| GET | `/api/admin/users` | Admin: every account; filters `role`, `status`, `search`. Each row has `can_manage` |
| POST | `/api/admin/users` | Admin: create `{ role, name, username, email?, password, subjects? (teacher), subject_id, teacher_id, class_name (student) }` |
| PATCH | `/api/admin/users/:id` | Admin: edit `{ name?, email?, status?, class_name?, subject_id?, teacher_id?, subjects? }` |
| POST | `/api/admin/users/:id/role` | Admin: change role `{ role }` (admin roles need a super admin) |
| POST | `/api/admin/users/:id/password` | Admin: set a new password `{ password }` |
| DELETE | `/api/admin/users/:id` | Super admin: delete an account |
| GET | `/api/notes` | Notes index for my subjects with progress per chapter; `/api/notes/search?q=` searches note text |
| GET | `/api/notes/:subject/:chapter` | One note with the questions of that topic and my progress |
| PUT | `/api/notes/:subject/:chapter` | Teacher: edit a note `{ title, summary, body }` |
| * | `/api/note-uploads` | Notes shared by students and teachers: photos, a PDF or a Word file → Claude types them out and sorts them by topic → the writer checks → a teacher of the subject approves → they show on the topic page. At most 5 a day for a student (12 pages each), 20 for a teacher (30 pages) |
| GET | `/api/cards` | Flashcard decks for my subjects with how many are due; `/api/cards/:subject?chapter=` returns the cards |
| POST | `/api/cards/:id/review` | Record a review `{ known: true|false }`, moves the card between boxes |
| * | `/api/physics-group` | The private study group of teachers who take AS Physics: plan, ticks, lists of questions, notes, cards, chat, members. Everybody who is not a member gets 404, admins too. A super admin starts it; its lead adds and removes members. The plan, notes and cards are the files in `seed/study/` |
| * | `/api/arena` | The competition: `/me`, `/league` (everybody), `/league/class?class=` (one class, and class against class), `/boards/:board` (`?class=` for one class), `/awards`, `/names`, `/players/:id`, and `/duels`. Ratings, leagues and awards are worked out again from the saved answers (`src/arena.js`), only duels are stored. Two students can duel again and again, but only their first two duels of a day count. `/rules` has the numbers of the rules, and `/why/me` (teachers: `/why/:id`) shows where each point of the week came from and what moved the rating |
| teacher | `/api/teacher/quizzes` | The live quiz: a teacher's quizzes, `/games` to open one with a class, `/games/:id` (the big screen), `/next` and `/end` |
| teacher | `/api/teacher/tests` | The official test of a class: open one, `/:id` (who writes, then the results), `/start`, `/time`, `/end`, `/cancel` (a question counts for nobody), `/share` |
| student | `/api/tests` | The official test: my results, `/:id`, `/:id/join`, `/:id/answers`, `/:id/submit`. Each student has their own order of questions and answers, and the right answers are sent only after `/share` (`src/classTest.js`) |
| student | `/api/quiz` | The live quiz: `/now` (is my class playing?), `/:id`, `/:id/join`, `/:id/answer`. A request with `?key=` waits until something changes (`src/quiz.js`) |
| | Homework first | While a student has homework to hand in (not a mock exam), the lists of questions, practice questions and new duels answer 409 with `code: homework_first` (`src/homeworkFirst.js`). A question open when the homework arrived can be finished for two hours, and a started duel too |
| GET | `/api/teacher/duels` | Teachers: the duels of the last 30 days with their own students: who asked whom, in what, and the result |
| PUT | `/api/chat/:class/messages/:id/reaction` | React to a message in the class chat `{ emoji }`, one reaction for each person; `null` takes it back. The emojis are a fixed, friendly list (`src/routes/chat.js`) |
| GET | `/api/papers` | Papers, chapters, exam sittings and your progress |
| GET | `/api/papers/:paper/questions` | Question list; filters `chapter`, `exam`, `type`, `search`, `status` (`new`/`review`/`done`), `bookmarked=1` |
| GET | `/api/papers/:paper/next` | Suggested next question (optional `chapter`) |
| POST | `/api/questions/:id/ask` | "Ask why" `{ text }` → `{ reply, left }`: a short chat about one question after the student has answered it. Claude Haiku 5.5, at most 6 messages for a question and 30 a day; not saved, and nothing about the student is sent except their answer |
| GET | `/api/questions/:id/explain?letter=B` | Why one option of a multiple-choice question is right or wrong |
| GET | `/api/questions/:id` | Question, mark scheme, previous/next and your tries |
| POST | `/api/questions/:id/attempts` | Save a marked answer `{ answer, ticked, awarded }` |
| PUT / DELETE | `/api/questions/:id/bookmark` | Save / unsave a question |
| GET | `/api/bookmarks` | Saved questions |
| GET | `/api/stats` | Totals, weakest topics, recent answers, streak |
| DELETE | `/api/progress?paper=N` | Clear your answers for one paper (or all, without `paper`) |

## Telegram bot for website requests

Anyone can write to the bot what they would like changed. The super admin approves or rejects each request, in Telegram
or on the "Website requests" page (`/admin/requests`). Approving only puts a request on the list to build: nothing
written to the bot can change the website. The code is in `src/telegram.js`.

1. In Telegram, @BotFather makes a bot (`/newbot`) and gives its token.
2. Paste the token on the "Website requests" page. It is saved encrypted, with a key made from `JWT_SECRET`, so a new
   `JWT_SECRET` means entering the token again. No setting on the host is needed.
3. "Connect my Telegram" makes a link that works once, for 15 minutes. Whoever opens it becomes the approver.

In Telegram the approver can approve, reject, block, ask the person one question (their next message is the answer), list
what is waiting or still to build, and mark a request as finished. People can see their own requests and take one back.

The reading key lets a program on the developer's computer see which approved requests are waiting. It can only read that
list. The page shows how to save it in a file on that computer; never put it in this repository.

Pictures (JPEG, PNG, WebP up to 3 MB) can come with the words, before them or within 10 minutes after them. They are in
`change_request_pictures` and are deleted when a request is taken back, and 30 days after it is finished or rejected.

Limits: 1,000 characters and 5 pictures a request, 5 a day from one person, 100 waiting. `TELEGRAM_BOT=false` turns the bot off, for
example on a second copy of the server: only one copy can read a bot's messages.

## Tests

Start the server against an empty local database (never the live one), then run the checks in `test/`. The first one expects a database with only the teacher `t.test`; each file says what it needs at the top.

```bash
node test/numbers.mjs          # needs no server or database
node test/e2e-api.mjs
node test/e2e-chat.mjs
node test/e2e-notes.mjs   # shared notes, and corrected maximum marks
node test/e2e-roster.mjs
node test/e2e-homework.mjs
node test/e2e-arena.mjs   # ratings, leagues, duels
node test/e2e-test.mjs    # the official test: own order, one clock, no answers before sharing
node test/e2e-quiz.mjs    # the live quiz: fair, no cheating, a full class
node test/e2e-group.mjs   # the private study group
node test/e2e-first.mjs
node test/e2e-statistics.mjs # the server must have loaded its questions
node test/e2e-telegram.mjs   # start the server with TELEGRAM_API=http://127.0.0.1:4999 for this one
```
