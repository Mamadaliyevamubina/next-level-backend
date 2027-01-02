import { query } from './db.js';
import { ZONE } from './learning.js';

// What a student should do next: the topics where the most marks are still lost, and what there is to revise each of them
// with. The student sees it on My progress, and the teacher sees the same list in the statistics.
// A mark that students gave themselves says nothing about what they know, so it is left out everywhere here.

// A mistake is put right when the question gets every mark on a LATER day. The answer is shown after the first try, so the
// same question right again a minute later proves nothing. f = the first try.
export const PUT_RIGHT = `EXISTS (SELECT 1 FROM attempts a WHERE a.user_id = f.user_id AND a.question_id = f.question_id
  AND a.marked_by NOT IN ('waiting', 'self') AND a.awarded >= a.marks
  AND (a.created_at AT TIME ZONE '${ZONE}')::date > (f.created_at AT TIME ZONE '${ZONE}')::date)`;

// Seconds since the answer before this one, for every answer of these students ($1). Empty after a break, and for the answers of a
// mock exam, which are all saved together.
export const PACES = `SELECT id, CASE WHEN secs > 0 AND secs <= 900 THEN secs END AS secs FROM (
  SELECT id, extract(epoch FROM created_at - lag(created_at) OVER (PARTITION BY user_id ORDER BY created_at, id))::float AS secs
    FROM attempts WHERE user_id = ANY($1)) x`;
// Too fast to have read an exam question: a letter within 15 seconds of the answer before, anything else within 8.
export const isQuick = (type, secs) => secs !== null && secs < (type === 'multiple-choice' ? 15 : 8);
export const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);

const ENOUGH = 3; // answers before a topic is judged
const GOOD = 0.75; // from here a topic only needs its mistakes done again
const SHOWN = 3; // topics of a subject

// The topics of these tries, the one with the most to win first. tries: { chapter, topic, paper, subtopic, awarded, marks, right }.
export function weakTopics(tries) {
  const topics = new Map();
  for (const t of tries) {
    const key = `${t.chapter}|${t.topic}`;
    if (!topics.has(key)) topics.set(key, { chapter: t.chapter, name: t.topic, answered: 0, earned: 0, available: 0, mistakes: 0, lost: 0, papers: new Map(), parts: new Map() });
    const x = topics.get(key);
    x.answered += 1; x.earned += t.awarded; x.available += t.marks;
    if (t.awarded >= t.marks || t.right) continue;
    const lost = t.marks - t.awarded;
    x.mistakes += 1; x.lost += lost;
    x.papers.set(t.paper, (x.papers.get(t.paper) || 0) + 1);
    if (t.subtopic) x.parts.set(t.subtopic.toLowerCase(), { name: t.subtopic, lost: (x.parts.get(t.subtopic.toLowerCase())?.lost || 0) + lost });
  }
  const share = (x) => x.earned / x.available;
  return [...topics.values()]
    .filter((x) => x.mistakes > 0 && x.answered >= ENOUGH && (share(x) < GOOD || x.mistakes >= 5))
    // Marks still lost count most, and a low result makes a topic more urgent.
    .sort((a, b) => b.lost * (1.3 - share(b)) - a.lost * (1.3 - share(a)) || a.chapter - b.chapter)
    .slice(0, SHOWN)
    .map(({ papers, parts, lost, ...x }) => ({
      ...x, paper: [...papers].sort((a, b) => b[1] - a[1])[0][0], here: Math.max(...papers.values()), // the paper with the most of them, and how many
      parts: [...parts.values()].sort((a, b) => b.lost - a.lost).slice(0, 3).map((p) => p.name),
    }));
}

// subject: only this one, or null for every subject of the student.
export async function nextSteps(userId, subject = null) {
  const { rows } = await query(
    `SELECT p.subject_id, s.name AS subject, q.paper, q.chapter, c.name AS topic, q.subtopic, q.answer_type, f.awarded, f.marks, f.marked_by = 'self' AS self,
            f.awarded < f.marks AND ${PUT_RIGHT} AS right, pace.secs
       FROM first_attempts f JOIN questions q ON q.id = f.question_id JOIN papers p ON p.number = q.paper AND NOT p.hidden
       JOIN subjects s ON s.id = p.subject_id JOIN chapters c ON c.paper = q.paper AND c.number = q.chapter LEFT JOIN (${PACES}) pace ON pace.id = f.id
      WHERE f.user_id = ANY($1) AND f.marks > 0 AND ($2::int IS NULL OR p.subject_id = $2)`, [[userId], subject]);
  const tries = rows.filter((t) => !t.self);
  const steps = [...new Set(tries.map((t) => t.subject_id))].flatMap((id) => {
    const list = tries.filter((t) => t.subject_id === id);
    return weakTopics(list).map((x) => ({ subject_id: id, subject: list[0].subject, ...x }));
  });
  if (steps.length) {
    // What there is on each topic: notes, flashcards, and the pages of the book that a teacher wrote down.
    const { rows: has } = await query(
      `SELECT t.subject_id, t.chapter,
              EXISTS (SELECT 1 FROM notes n WHERE n.subject_id = t.subject_id AND n.chapter = t.chapter)
                OR EXISTS (SELECT 1 FROM class_notes n WHERE n.subject_id = t.subject_id AND n.chapter = t.chapter) AS notes,
              (SELECT count(*)::int FROM cards k WHERE k.subject_id = t.subject_id AND k.chapter = t.chapter) AS cards,
              (SELECT b.pages FROM topic_books b WHERE b.subject_id = t.subject_id AND b.chapter = t.chapter) AS book
         FROM unnest($1::int[], $2::int[]) AS t(subject_id, chapter)`, [steps.map((s) => s.subject_id), steps.map((s) => s.chapter)]);
    steps.forEach((s, i) => { const { notes, cards, book } = has[i]; Object.assign(s, { notes, cards, book }); });
  }
  const letters = tries.filter((t) => t.answer_type === 'multiple-choice' && t.secs !== null);
  const quick = letters.filter((t) => isQuick(t.answer_type, t.secs));
  const part = (list) => ({ answered: list.length, earned: list.reduce((t, x) => t + x.awarded, 0), available: list.reduce((t, x) => t + x.marks, 0) });
  return { steps, pace: { median: median(letters.map((t) => t.secs)), quick: part(quick), steady: part(letters.filter((t) => !quick.includes(t))) } };
}
