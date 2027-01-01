import { query } from './db.js';

// What a student has really learned, for the profile: points, levels, the calendar, the streak and the badges.
// Only marks that were earned count, so it grows by learning and not by opening the site or repeating answers:
//  - the first try at a question, checked by the site, the AI or a teacher (never a mark students gave themselves);
//  - a mistake put right on a LATER day, for the marks that were missing. The answer is shown after the first try, so
//    trying again at once proves nothing.
//  - Practice answers sent within a few seconds of the one before are guesses, and do not count.
// Nothing here is stored: it is worked out from the saved answers, so a corrected mark corrects the profile too.

export const ZONE = 'Asia/Tashkent'; // the school's day, not the server's
const RUSHED_MS = 5000;
export const DAY_NEEDS = 3; // questions with marks before a day counts for the streak
const REST_EVERY = 7; // one missed day in this many days does not end a streak

const DAY_MS = 86400000;
const num = (day) => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

// Level 1 starts at 0 points, level 2 at 20, level 3 at 60, level 4 at 120 …: each level is a little longer.
export const levelStart = (level) => 10 * level * (level - 1);
export function levelOf(points) {
  let level = 1;
  while (points >= levelStart(level + 1)) level += 1;
  return { level, from: levelStart(level), next: levelStart(level + 1) };
}

// Every try of one student, or of all of them (null), oldest first. Released mock exams count on the day they were handed in.
export async function triesOf(userId) {
  const { rows } = await query(
    `SELECT t.*, extract(epoch FROM t.at)::float * 1000 AS ms, to_char(t.at AT TIME ZONE '${ZONE}', 'YYYY-MM-DD') AS day,
            q.paper, q.chapter, q.exam_code, q.answer_type, p.hidden, s.id AS subject_id, s.name AS subject
       FROM (SELECT user_id, id, question_id, awarded, marks, marked_by, assignment_id, created_at AS at FROM attempts
              WHERE ($1::int IS NULL OR user_id = $1) AND marked_by <> 'waiting'
             UNION ALL
             SELECT m.student_id, NULL, m.question_id, coalesce(m.mark, 0), mq.marks, 'teacher', m.assignment_id, ast.submitted_at
               FROM mock_answers m JOIN assignments a ON a.id = m.assignment_id AND a.results_released_at IS NOT NULL
               JOIN assignment_students ast ON ast.assignment_id = a.id AND ast.student_id = m.student_id AND ast.submitted_at IS NOT NULL
               JOIN questions mq ON mq.id = m.question_id
              WHERE ($1::int IS NULL OR m.student_id = $1) AND btrim(m.answer) <> '') t
       JOIN questions q ON q.id = t.question_id JOIN papers p ON p.number = q.paper LEFT JOIN subjects s ON s.id = p.subject_id
      ORDER BY t.at, t.id`, [userId]);
  return rows;
}

// The tries → what was gained by each: [{ id, day, points, first, fixed, … }], and how each question stands now.
export function gainsOf(tries) {
  const questions = new Map();
  const gains = [];
  let before = 0;
  for (const t of tries) {
    const honest = t.marked_by !== 'self' && !(t.marked_by === 'auto' && !t.assignment_id && t.ms - before < RUSHED_MS);
    before = t.ms;
    const awarded = honest ? t.awarded : 0;
    const q = questions.get(t.question_id);
    const gain = (points, more) => gains.push({ id: t.id, question_id: t.question_id, day: t.day, ms: t.ms, points, subject_id: t.subject_id, subject: t.subject, ...more });
    if (!q) {
      questions.set(t.question_id, { ...t, honest, first: awarded, best: awarded, last: t.day });
      if (awarded > 0) gain(awarded, { first: true, full: awarded >= t.marks });
    } else if (t.day !== q.last) {
      if (awarded > q.best) {
        gain(awarded - q.best, { fixed: awarded >= t.marks });
        q.best = awarded;
      }
      q.last = t.day;
    }
  }
  return { gains, questions };
}

// Days in a row with enough learned questions. One missed day a week is a rest day: the streak waits. Today never
// ends a streak, because it is not over yet.
export function streakOf(counts, today) {
  const days = Object.keys(counts).sort();
  if (!days.length) return { streak: 0, longest: 0, resting: false };
  const end = num(today);
  let streak = 0;
  let longest = 0;
  let rest = -Infinity;
  for (let n = num(days[0]); n <= end; n += 1) {
    if ((counts[dayOf(n)] || 0) >= DAY_NEEDS) { streak += 1; longest = Math.max(longest, streak); } else if (n === end) break;
    else if (streak && n - rest >= REST_EVERY) rest = n;
    else streak = 0;
  }
  return { streak, longest, resting: streak > 0 && rest === end - 1 };
}

const BADGES = [
  ['solver', 'Right first time', 'questions with full marks on the first try', [10, 50, 150, 400, 1000]],
  ['streak', 'Steady', 'days in a row', [3, 7, 14, 30, 60]],
  ['fixer', 'Mistake fixer', 'mistakes put right on a later day', [3, 15, 50, 120, 300]],
  ['topics', 'Topic expert', 'topics with 80% or more in at least 8 questions', [1, 5, 12, 25, 50]],
  ['papers', 'Whole paper', 'past papers with every question answered', [1, 3, 8, 15, 30]],
  ['week', 'Strong week', 'weeks with 20 questions at 75% or more', [1, 4, 10, 20, 30]],
  ['notes', 'Note writer', 'topics of your notes that a teacher approved', [1, 3, 8, 15, 30]],
];

const byKey = (list, key) => {
  const out = new Map();
  for (const x of list) { const k = key(x); if (k) { if (!out.has(k)) out.set(k, []); out.get(k).push(x); } }
  return out;
};
const share = (list) => list.reduce((t, q) => t + q.first, 0) / list.reduce((t, q) => t + q.marks, 0);

// Numbers from outside the answers: approved notes, and how many questions each past paper has.
async function extras(userId) {
  const [{ rows: [n] }, { rows: sizes }] = await Promise.all([
    query("SELECT count(*)::int AS notes FROM class_notes c JOIN note_uploads u ON u.id = c.upload_id WHERE u.user_id = $1", [userId]),
    query('SELECT paper, exam_code, count(*)::int AS n FROM questions WHERE exam_code IS NOT NULL GROUP BY paper, exam_code'),
  ]);
  return { notes: n.notes, sizes: new Map(sizes.map((s) => [`${s.paper}|${s.exam_code}`, s.n])) };
}

function summary(tries, { notes, sizes }, today) {
  const { gains, questions } = gainsOf(tries);
  const all = [...questions.values()];
  const points = gains.reduce((t, g) => t + g.points, 0);
  const counts = {};
  for (const g of gains) counts[g.day] = (counts[g.day] || 0) + 1;
  const run = streakOf(counts, today);
  const honest = all.filter((q) => q.honest && !q.hidden);
  const values = {
    solver: gains.filter((g) => g.full).length,
    streak: run.longest,
    fixer: gains.filter((g) => g.fixed).length,
    topics: [...byKey(honest, (q) => `${q.subject_id}|${q.chapter}`).values()].filter((l) => l.length >= 8 && share(l) >= 0.8).length,
    papers: [...byKey(honest, (q) => q.exam_code && `${q.paper}|${q.exam_code}`)].filter(([k, l]) => sizes.get(k) >= 10 && l.length >= sizes.get(k)).length,
    week: [...byKey(honest, (q) => Math.floor((num(q.day) + 3) / 7)).values()].filter((l) => l.length >= 20 && share(l) >= 0.75).length,
    notes,
  };
  const badges = BADGES.map(([key, name, what, steps]) => ({ key, name, what, steps, value: values[key], tier: steps.filter((s) => values[key] >= s).length }));
  return { points, ...levelOf(points), counts, today: counts[today] || 0, ...run, badges, gains, questions: all };
}

export const todayHere = async () => (await query(`SELECT to_char(now() AT TIME ZONE '${ZONE}', 'YYYY-MM-DD') AS day`)).rows[0].day;

// Everything for the profile page.
export async function learning(userId) {
  const [tries, more, today] = await Promise.all([triesOf(userId), extras(userId), todayHere()]);
  const s = summary(tries, more, today);
  const subjects = [...byKey(s.questions.filter((q) => q.subject_id), (q) => q.subject_id)].map(([id, list]) => ({
    id, name: list[0].subject, answered: list.length, full: list.filter((q) => q.first >= q.marks).length,
    points: s.gains.filter((g) => g.subject_id === id).reduce((t, g) => t + g.points, 0),
  })).sort((a, b) => b.points - a.points || a.name.localeCompare(b.name));
  // What was learned on each of the last ten active days, subject by subject.
  const days = [...byKey(s.gains, (g) => g.day)].slice(-10).reverse().map(([day, list]) => ({
    day, points: list.reduce((t, g) => t + g.points, 0),
    subjects: [...byKey(list, (g) => g.subject || 'Other')].map(([name, l]) => ({ name, questions: l.length, full: l.filter((g) => g.full).length, fixed: l.filter((g) => g.fixed).length })),
  }));
  const { gains, questions, ...rest } = s;
  return { ...rest, date: today, day_needs: DAY_NEEDS, subjects, days, questions };
}

export const streak = async (userId) => {
  const [tries, today] = await Promise.all([triesOf(userId), todayHere()]);
  const counts = {};
  for (const g of gainsOf(tries).gains) counts[g.day] = (counts[g.day] || 0) + 1;
  return streakOf(counts, today).streak;
};

// What one answer changed: the points it gave, a new level, new badges. For the line under a checked answer.
export async function gainFrom(userId, attemptId) {
  const [tries, more, today] = await Promise.all([triesOf(userId), extras(userId), todayHere()]);
  const now = summary(tries, more, today);
  const before = summary(tries.filter((t) => t.id !== attemptId), more, today);
  const { level, from, next, points, streak: days } = now;
  return {
    gained: now.gains.find((g) => g.id === attemptId)?.points || 0, points, level, from, next, today: now.today, streak: days,
    new_level: level > before.level,
    new_day: now.today === DAY_NEEDS && before.today < DAY_NEEDS,
    new_badges: now.badges.filter((b, i) => b.tier > before.badges[i].tier).map(({ name, what, steps, tier }) => ({ name, what, step: steps[tier - 1] })),
  };
}
