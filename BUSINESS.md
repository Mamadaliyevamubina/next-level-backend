# Business 9609 and Economics 9708

Both are AS Level subjects, but students in grades 9 to 12 can take them (`subjects.all_grades`).

| Paper | Number | Question parts |
|---|---|---|
| Business Paper 1 | 61 | 452 |
| Business Paper 2, each question with its case study | 62 | 467 |
| Business topic practice, written by the school | 63 | 41 |
| Economics Paper 1, multiple choice | 71 | 1,256 |
| Economics Paper 2, data response and essays | 72 | 461 |

The papers are from 2021 to 2026. The examiners' comments on these papers are in
`seed/as-examiner-reports.json`. There are 20 Business notes with 218 flashcards, and 30 Economics notes with 227.

## How it reaches the live server

Nothing to run. At each start the server compares the files in `seed/` with what it loaded last time and loads the
changed ones (`src/content.js`). It never touches users, answers or assignments, and never overwrites a note a teacher
edited in the app.

To change the content, edit the sources in the Next-Level repo (`tools/as-papers`), build, and copy the JSON files here.

## Give a teacher to whole classes

Super admin: Admin page, "Add a subject teacher to whole classes". Every student in the chosen classes gets the subject.

## Known limits

- Where Cambridge removed an extract for copyright reasons, Economics Paper 2 Question 1 is left out.
- A few questions that Cambridge discounted, and parts of Feb/March 2026, are missing.
- Business and Economics mark analysis and evaluation by levels, so students marking themselves choose the mark.
- A teacher should read the notes and improve them in the app.

## AI marking

A–D questions are marked without AI. For written answers an admin adds `GEMINI_API_KEY` (and `GROQ_API_KEY` as a
backup) in Coolify, Environment Variables, and redeploys. `/api/health` then says `enabled: true`. Free models are
weaker on long answers, and teachers can always correct a mark.
