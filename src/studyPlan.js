import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The AS Physics plan of the private teachers' group (routes/physicsGroup.js), read once when the server starts:
//   seed/study/as-physics.json       days with the video to watch first (best: id, title, length, channel), more videos and questions, practical themes, timed papers, exam dates
//   seed/study/as-physics-notes.md   "# chapter | first day-last day | title", then the note;
//                                    "![text](figure-name)" is a drawing of the website (PhysicsFigure.jsx)
//   seed/study/as-physics-cards.txt  "day | question | answer", one card on a line
// Notes and cards stay here, not in the tables of the school's own notes: only members of the group may read them.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../seed/study');
const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');

export const PLAN = JSON.parse(read('as-physics.json'));
export const PAPERS = PLAN.papers;
const chapterOfDay = new Map(PLAN.days.map((d) => [d.n, d.chapter]));

export const NOTES = read('as-physics-notes.md').split(/^# /m).slice(1).map((part) => {
  const line = part.indexOf('\n');
  const [chapter, days, title] = part.slice(0, line).split(' | ').map((s) => s.trim());
  const [from, to = from] = days.split('-').map(Number);
  return { chapter: Number(chapter), from, to, title, body: part.slice(line).trim() };
});

// A card is known by its question, so its answer can be corrected without losing anybody's progress.
export const CARDS = read('as-physics-cards.txt').split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => {
  const [day, front, ...back] = l.split(' | ');
  return { id: crypto.createHash('sha256').update(front.trim()).digest('hex').slice(0, 12), day: Number(day), chapter: chapterOfDay.get(Number(day)), front: front.trim(), back: back.join(' | ').trim() };
});

// Dates are plain 'YYYY-MM-DD' words in the school's time zone.
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tashkent' }).format(new Date());
export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

// Everything in the plan in order of date. Monday to Thursday a topic, Friday a review, Saturday practical skills; then
// the timed papers of 2025 up to the exams, with a review on the other weekdays.
export const ITEMS = (() => {
  const items = PLAN.days.map((d) => ({ key: `d${d.n}`, date: d.date, kind: 'day', n: d.n, title: d.title, aim: d.aim, chapter: d.chapter, best: d.best, videos: d.videos, questions: d.questions, parts: ['video', 'note', 'cards', 'questions'] }));
  const review = (date) => ({ key: `r${date}`, date, kind: 'review', title: 'Review', aim: 'Your mistakes, ten mixed questions and the cards that are due', parts: ['mistakes', 'mix', 'cards'] });
  const last = PLAN.days[PLAN.days.length - 1].date;
  PLAN.lab.weeks.forEach((w, i) => items.push({ key: `l${i + 1}`, date: addDays(PLAN.first, i * 7 + 5), kind: 'lab', title: w.title, aim: 'Practical skills for Paper 3, or a day to catch up', videos: w.videos, parts: ['video', 'practice'] }));
  for (let d = addDays(PLAN.first, 4); d <= addDays(last, 1); d = addDays(d, 7)) items.push(review(d));
  for (const m of PLAN.mocks) items.push({ key: `m${m.paper}-${m.exam}`, date: m.date, kind: 'mock', title: m.title, aim: 'The whole paper with the real time limit', paper: m.paper, exam: m.exam, parts: ['paper', 'mistakes'] });
  const exams = PLAN.exams.map((e) => ({ key: `x${e.date}`, date: e.date, kind: e.kind, title: e.title, aim: '', parts: [] }));
  const practical = exams.find((e) => e.title.startsWith('Paper 3')).date;
  const taken = new Set([...items, ...exams].map((i) => i.date));
  for (let d = addDays(last, 4); d < exams[exams.length - 1].date; d = addDays(d, 1)) {
    if (taken.has(d) || [0, 6].includes(weekday(d))) continue;
    if (d < practical && d >= addDays(practical, -3)) items.push({ key: `p${d}`, date: d, kind: 'lab', title: 'Practical skills before Paper 3', aim: 'Tables, graphs, uncertainties, and limitations with improvements', videos: PLAN.lab.weeks[13].videos, parts: ['video', 'practice'] });
    else items.push(review(d));
  }
  return [...items, ...exams].sort((a, b) => a.date.localeCompare(b.date));
})();
export const itemOf = (key) => ITEMS.find((i) => i.key === key);
export const PLAN_IDS = PLAN.days.flatMap((d) => d.questions);
