# Business 9609, notes, flashcards and free AI marking in Next Level

Everything here works on top of the two fix branches already committed on your Mac. Nothing touches the live site until you deploy it yourself. The blank page after approval is fixed by the frontend branch, but only once you push it: until then the live site still has the bug.

What is loaded: subject `Business (9609)`, two papers, 19 chapters (one per syllabus topic, 1.1 Enterprise ... 5.5 Budgets).

- Paper 1 (number 61): 275 Cambridge past-paper question parts, 2023 to 2026, with the mark-scheme text.
- Topic practice (number 63): 41 school-made questions (38 multiple choice, 3 calculations), each with a real key.
- Notes: 20 topic notes (one per chapter with content) and 41 flashcards, in `seed/business-notes.json` and `seed/business-cards.json`.
- Paper 2 (number 62) is NOT loaded yet: its questions refer to a case study that is not in the data.
- 32 school-made open questions are NOT loaded: their "answer guide" is one generic sentence, not a mark scheme.

## Put it on the live site (nothing existing is changed or deleted)

1. Merge and push the backend and frontend changes, let Coolify redeploy the backend and GitHub Pages rebuild the frontend.
2. In Coolify, open the backend service's terminal and run:  `npm run seed:business`
   It adds or updates the Business questions, the 20 topic notes and the 41 flashcards. It never touches users, attempts, assignments or other subjects, and it never overwrites a note a teacher has edited in the app.
3. In the app, an admin gives Business to the teacher who teaches it (Admin > teachers > subjects), so students can pick that teacher when they sign up.

## Rebuild the seed files

    python3 tools/build_business_seed.py path/to/business_9609_v3_bank.json seed
    cp seed/business-*.json ../9618-practice/data/      # the open (no account) practice reads these

## Known limits of the data

- The mark-scheme text is raw text pulled from the Cambridge PDFs (lowercase, one run of words). For 186 of the 275 questions the text stops early (the bank kept only 1,800 characters). Those are marked confidence "low" and the page says so. The AI marker is told how to cope; students marking themselves should check the printed scheme.
- Business marks analysis and evaluation by levels, so students set their mark with the - and + buttons instead of ticking single points.
- Topic labels and difficulty came from automatic classification in the original bank and may need a teacher's check.
- Papers 2, 3 and 4 are links only on the Past papers page (`data/past-paper-lists.json` in the frontend). Oct/Nov 2026 is not published yet.

## Turn on free AI marking (you do this part, I never handle keys)

1. Create a free key at https://aistudio.google.com/apikey (Google Gemini). A second free key from https://console.groq.com/keys (Groq) is a good backup, because the free plans have daily limits.
2. In Coolify, open the backend, Environment Variables, and add `GEMINI_API_KEY` (and `GROQ_API_KEY` if you made one). Redeploy.
3. Check it: open `/api/health` on the backend address. The "ai" part should say `enabled: true` and list the provider. Or run `npm run ai:check` in the Coolify terminal.

Be honest about what you get. Free models mark short factual answers reasonably, but they are weaker than Claude on longer written answers and on questions that depend on a diagram. Teachers can still correct a mark. Free plans also differ in how they may use the text you send, so read the provider's terms before students type real answers into it. If a free key runs out for the day, the next provider is tried, and if all are out, students are told to use "Mark it myself".

## What still needs a human

- The notes are summaries built from the question bank and the syllabus outline. A teacher should read each one and edit it in the app (open the note, "Edit this note"). Edits are kept when you reseed.
- Paper 2 case studies are not in the Business bank yet, so Paper 2 practice is incomplete until you provide them.
- Many mark-scheme texts in the Business bank are shortened; the AI marker works from what is stored.
