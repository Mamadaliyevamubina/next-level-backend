import { query } from './db.js';
import { DAY_NEEDS, ZONE, gainsOf, streakOf, todayHere, triesOf } from './learning.js';
import { settleDuels } from './duels.js';

// The competition: a rating as in chess, weekly leagues, duels and awards.
// Like the profile (learning.js), nothing of it is stored. Everything is played again from the saved answers, oldest
// first, so a mark that a teacher corrects also corrects the rating, the league and the awards. The result is kept in
// memory until an answer, a duel or a student changes.
//
// Rating: every question is an opponent. How strong it is comes from how other students did on it before. A right answer
// to a hard question gives a lot, a wrong answer to an easy one costs a lot. Only first tries count. Putting a mistake
// right on a later day gives half of the lost rating back, so a wrong answer is worth looking at again.

const START = 1000;
const FLOOR = 100;
export const SETTLED = 10; // rated answers before a rating is no longer marked as new ("?")
const TITLE_AFTER = 30; // and before it can earn a title
export const TITLES = [[1100, 'S', 'Scholar'], [1200, 'E', 'Expert'], [1300, 'M', 'Master'], [1450, 'GM', 'Grandmaster']];

export const LEAGUES = ['Bronze', 'Silver', 'Gold', 'Crystal', 'Champion', 'Legend'];
export const UP_NEEDS = 30; // points before a place at the top takes a student up
export const STAY_NEEDS = 10; // points that keep a student in the league
export const DAY_CAP = 100; // points of one day that count: coming back tomorrow beats staying up all night
export const DUEL_POINTS = 10;
export const PAIR_COUNT = 2; // so many duels of the same two count in a day; more are friendly, so friends cannot trade wins
export const GUESSES = 4; // multiple choice has four answers: of four guesses one is right, so three wrong ones take one point back
const SILENT = 0.1; // a week in which fewer students than this took part is a holiday: nobody goes down

const DAY = 86400000;
const num = (day) => Date.parse(`${day}T00:00:00Z`) / DAY;
const dayOf = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const weekOf = (day) => Math.floor((num(day) + 3) / 7); // Monday to Sunday
export const mondayOf = (week) => dayOf(week * 7 - 3);
const FIRST_WEEK = weekOf('2026-12-28');
const clamp = (x) => Math.min(0.95, Math.max(0.05, x));

// What a student with this rating is expected to get, from 0 to 1, when others got `mean` on average. Guessing gives a
// quarter in multiple choice, so a right guess earns little and guessing everything loses rating.
export function expected(rating, mean, choice) {
  const p = clamp(choice ? (mean - 0.25) / 0.75 : mean);
  const strength = START - 400 * Math.log10(p / (1 - p));
  const e = 1 / (1 + 10 ** ((strength - rating) / 400));
  return choice ? 0.25 + 0.75 * e : e;
}
const stepOf = (n) => (n < 20 ? 40 : n < 60 ? 28 : 18); // new ratings move faster

// The points that take a student up, and those that keep them in the league, if the week ended now. list: the league in
// order, [{ points }]. The lines are points and not places, so students with equal points always go the same way.
export function lines(list) {
  const active = list.filter((p) => p.points > 0).length;
  const quarter = Math.max(3, Math.ceil(active / 4));
  const safe = active - Math.floor(active / 4); // the last quarter of those who took part goes down, and everybody under the minimum
  return { up: Math.max(UP_NEEDS, list[Math.min(quarter, list.length) - 1]?.points || 0), stay: Math.max(STAY_NEEDS, list[safe - 1]?.points || 0) };
}
export function zones(list, league, silent = false) {
  const { up, stay } = lines(list);
  return list.map(({ points }) => {
    if (league < LEAGUES.length - 1 && points >= up) return 'up';
    if (league > 0 && !silent && points < stay) return 'down';
    return 'stay';
  });
}

// What one day gave for the league. parts: marks of first tries (written, choice), wrong choices, mistakes put right, duels won.
const NOTHING = { written: 0, choice: 0, wrong: 0, fixed: 0, duels: 0, fast: 0, self: 0 };
export function dayPoints(parts) {
  const back = Math.min(parts.choice, Math.floor(parts.wrong / (GUESSES - 1)));
  const raw = parts.written + parts.choice - back + parts.fixed + parts.duels * DUEL_POINTS;
  return { back, raw, points: Math.min(DAY_CAP, raw) };
}

const AWARDS = {
  points: { name: 'Player of the week', what: 'points', least: 30 },
  sharp: { name: 'Sharpest mind', what: '% of the marks', least: 50 },
  climber: { name: 'Climber of the week', what: 'rating', least: 10 },
  fixer: { name: 'Mistake hunter', what: 'mistakes put right', least: 3 },
  duels: { name: 'Duel champion', what: 'duels won', least: 2 },
};
const SHARP_ANSWERS = 20;

const best = (list, value, least) => {
  const top = Math.max(-Infinity, ...list.map(value));
  return top >= least ? { value: top, ids: list.filter((p) => value(p) === top).map((p) => p.id) } : null;
};

// The winners of one week. stats: [{ id, points, tried, earned, available, rating, fixed, duels }], classes: id → class.
function awardsOf(stats, classOf, sizes) {
  const out = {};
  const put = (key, list, value) => { const w = best(list, value, AWARDS[key].least); if (w) out[key] = w; };
  put('points', stats, (p) => p.points);
  put('sharp', stats.filter((p) => p.tried >= SHARP_ANSWERS), (p) => Math.round((p.earned / p.available) * 100));
  put('climber', stats, (p) => p.rating);
  put('fixer', stats, (p) => p.fixed);
  put('duels', stats, (p) => p.duels);
  const classes = new Map();
  for (const p of stats) if (classOf(p.id)) classes.set(classOf(p.id), (classes.get(classOf(p.id)) || 0) + p.points);
  const top = [...classes].map(([name, points]) => ({ name, value: Math.round((points / sizes.get(name)) * 10) / 10 })).sort((a, b) => b.value - a.value)[0];
  if (top?.value >= 1) out.class = top;
  return out;
}

// Plays everything again. students: [{ id, name, class_name }], tries: of all of them, oldest first, duels: settled ones.
export function replay({ students, tries, duels, today }) {
  const players = new Map(students.map((s) => [s.id, {
    ...s, ratings: new Map(), history: [], days: new Map(), changes: new Map(), lost: new Map(), weeks: new Map(),
    league: 0, leagues: [], awards: [], gave: new Map(), log: [], duels: { won: 0, drawn: 0, lost: 0, run: 0, longest: 0 }, friendly: new Set(), met: new Map(), fixed: 0, points: 0,
  }]));
  const own = new Map();
  for (const t of tries) if (players.has(t.user_id)) { if (!own.has(t.user_id)) own.set(t.user_id, []); own.get(t.user_id).push(t); }
  const week = (p, day) => {
    const w = weekOf(day);
    if (!p.weeks.has(w)) p.weeks.set(w, { id: p.id, points: 0, tried: 0, earned: 0, available: 0, rating: 0, fixed: 0, duels: 0 });
    return p.weeks.get(w);
  };
  // `id`: the answer it came from, so that the page can say what that answer gave.
  const score = (p, day, part, by, id) => {
    if (!p.days.has(day)) p.days.set(day, { ...NOTHING });
    p.days.get(day)[part] += by;
    if (id) p.gave.set(id, { day, part, by });
  };

  const events = [];
  for (const [id, list] of own) {
    const p = players.get(id);
    const { gains, questions } = gainsOf(list);
    const counts = {};
    for (const g of gains) {
      counts[g.day] = (counts[g.day] || 0) + 1;
      p.points += g.points;
      if (g.fixed) { p.fixed += 1; week(p, g.day).fixed += 1; events.push({ ms: g.ms, kind: 'fixed', p, q: g, day: g.day }); }
      score(p, g.day, g.first ? (questions.get(g.question_id).answer_type === 'multiple-choice' ? 'choice' : 'written') : 'fixed', g.points, g.id);
    }
    Object.assign(p, streakOf(counts, today), { today: counts[today] || 0 });
    for (const q of questions.values()) {
      if (q.marked_by === 'self') score(p, q.day, 'self', 1, q.id);
      else if (q.awarded === 0 && q.answer_type === 'multiple-choice') score(p, q.day, 'wrong', 1, q.id);
      else if (!q.honest && q.awarded > 0) score(p, q.day, 'fast', 1, q.id);
      if (q.hidden || q.marks <= 0 || q.marked_by === 'self') continue;
      if (q.honest) { const w = week(p, q.day); w.tried += 1; w.earned += q.first; w.available += q.marks; }
      // A right answer within a few seconds of the one before is a lucky guess: it changes nothing. A wrong one counts.
      if (q.honest || q.awarded === 0) events.push({ ms: q.ms, kind: 'answer', p, q, day: q.day });
    }
  }
  for (const d of duels) if (players.has(d.challenger_id) && players.has(d.opponent_id)) events.push({ ms: d.ms, kind: 'duel', d, day: d.day });
  events.sort((x, y) => x.ms - y.ms);

  const ratingOf = (p, key) => {
    if (!p.ratings.has(key)) p.ratings.set(key, { rating: START, answers: 0, peak: START });
    return p.ratings.get(key);
  };
  const move = (p, key, by, day) => {
    const r = ratingOf(p, key);
    const next = Math.max(FLOOR, r.rating + by);
    const change = next - r.rating;
    r.rating = next;
    r.peak = r.answers < TITLE_AFTER ? next : Math.max(r.peak, next);
    if (key === 0) {
      const last = p.history[p.history.length - 1];
      if (last?.day === day) last.rating = next; else p.history.push({ day, rating: next, from: next - change });
      week(p, day).rating += change;
    }
    return change;
  };

  const papers = new Map(); // how students do on a paper, until a question has enough answers of its own
  const asked = new Map();
  const meanOf = (map, key, guess, weight) => { const m = map.get(key) || { sum: 0, n: 0 }; return (guess * weight + m.sum) / (weight + m.n); };
  const add = (map, key, x) => { const m = map.get(key) || { sum: 0, n: 0 }; m.sum += x; m.n += 1; map.set(key, m); };
  for (const { kind, p, q, d, day } of events) {
    if (kind === 'answer') {
      const choice = q.answer_type === 'multiple-choice';
      const result = Math.min(1, q.awarded / q.marks);
      const mean = meanOf(asked, q.question_id, meanOf(papers, `${q.paper}|${choice}`, 0.6, 10), 6);
      const weight = Math.min(1.5, 1 + 0.1 * (q.marks - 1)); // long answers count a little more
      for (const key of [0, q.subject_id].filter((k) => k !== null)) {
        const r = ratingOf(p, key);
        let by = Math.round(stepOf(r.answers) * weight * (result - expected(r.rating, mean, choice)));
        if (result === 1) by = Math.max(1, by);
        if (result === 0) by = Math.min(-1, by);
        r.answers += 1;
        const change = move(p, key, by, day);
        if (change < 0) p.lost.set(`${key}|${q.question_id}`, -change);
        if (key === 0) { p.changes.set(q.id, change); p.log.push({ kind, day, question_id: q.question_id, awarded: q.awarded, marks: q.marks, usual: Math.round(mean * 100), change }); }
      }
      add(asked, q.question_id, result);
      add(papers, `${q.paper}|${choice}`, result);
    } else if (kind === 'fixed') {
      for (const key of [0, q.subject_id].filter((k) => k !== null)) {
        const back = Math.ceil((p.lost.get(`${key}|${q.question_id}`) || 0) / 2);
        if (!back) continue;
        const change = move(p, key, back, day);
        if (key === 0) { p.changes.set(q.id, change); p.log.push({ kind, day, question_id: q.question_id, change }); }
        p.lost.delete(`${key}|${q.question_id}`);
      }
    } else {
      const [c, o] = [players.get(d.challenger_id), players.get(d.opponent_id)];
      const times = (c.met.get(`${day}|${o.id}`) || 0) + 1;
      c.met.set(`${day}|${o.id}`, times); o.met.set(`${day}|${c.id}`, times);
      if (times > PAIR_COUNT) { c.friendly.add(d.id); o.friendly.add(d.id); continue; }
      const sides = [[players.get(d.challenger_id), d.result === 'challenger'], [players.get(d.opponent_id), d.result === 'opponent']];
      const draw = d.result === 'draw';
      const before = [0, d.subject_id].map((key) => sides.map(([x]) => ratingOf(x, key).rating));
      sides.forEach(([x, won], i) => {
        [0, d.subject_id].forEach((key, k) => {
          const e = 1 / (1 + 10 ** ((before[k][1 - i] - before[k][i]) / 400));
          const change = move(x, key, Math.round(24 * ((draw ? 0.5 : won ? 1 : 0) - e)), day);
          if (key === 0) { x.changes.set(`duel-${d.id}`, change); x.log.push({ kind, day, other: sides[1 - i][0].id, result: draw ? 'draw' : won ? 'won' : 'lost', change }); }
        });
        const t = x.duels;
        if (draw) { t.drawn += 1; t.run = 0; } else if (won) { t.won += 1; t.run += 1; t.longest = Math.max(t.longest, t.run); week(x, day).duels += 1; score(x, day, 'duels', 1); } else { t.lost += 1; t.run = 0; }
      });
    }
  }

  // Week by week: who went up, who went down, and who won the awards.
  const all = [...players.values()];
  for (const p of all) {
    for (const [day, parts] of p.days) week(p, day).points += dayPoints(parts).points;
    p.log = p.log.slice(-15).reverse();
  }
  const sizes = new Map();
  for (const p of all) if (p.class_name) sizes.set(p.class_name, (sizes.get(p.class_name) || 0) + 1);
  const classOf = (id) => players.get(id).class_name;
  const pointsIn = (p, w) => p.weeks.get(w)?.points || 0;
  const table = (league, w) => all.filter((p) => p.league === league).map((p) => ({ p, points: pointsIn(p, w) }))
    .sort((a, b) => b.points - a.points || a.p.name.localeCompare(b.p.name));
  const statsOf = (w) => all.map((p) => p.weeks.get(w)).filter(Boolean);
  const now = weekOf(today);
  const silentIn = (w) => all.filter((p) => pointsIn(p, w) > 0).length < all.length * SILENT;
  const past = [];
  for (let w = FIRST_WEEK; w < now; w += 1) {
    const silent = silentIn(w);
    const results = LEAGUES.flatMap((name, league) => {
      const list = table(league, w);
      const go = zones(list, league, silent);
      return list.map((x, i) => ({ ...x, league, go: go[i], place: 1 + list.findIndex((y) => y.points === x.points), of: list.length }));
    });
    for (const r of results) {
      r.p.league += { up: 1, down: -1, stay: 0 }[r.go];
      if (r.points > 0 || r.go !== 'stay') r.p.leagues.push({ week: mondayOf(w), league: r.league, place: r.place, of: r.of, points: r.points, go: r.go });
    }
    const awards = awardsOf(statsOf(w), classOf, sizes);
    for (const key of Object.keys(AWARDS)) for (const id of awards[key]?.ids || []) players.get(id).awards.push({ week: mondayOf(w), key, name: AWARDS[key].name, value: awards[key].value, what: AWARDS[key].what });
    past.push({ week: mondayOf(w), awards });
  }

  const leagues = LEAGUES.map((name, league) => {
    const list = table(league, now);
    const go = zones(list, league);
    return list.map((x, i) => ({ id: x.p.id, points: x.points, go: go[i], place: 1 + list.findIndex((y) => y.points === x.points) }));
  });
  for (const p of all) {
    const r = p.ratings.get(0) || { rating: START, answers: 0, peak: START };
    Object.assign(p, { rating: r.rating, answers: r.answers, peak: r.peak, new: r.answers < SETTLED, week: p.weeks.get(now) || { points: 0, rating: 0, duels: 0, fixed: 0 } });
    p.title = r.answers >= TITLE_AFTER ? TITLES.filter(([from]) => r.peak >= from).pop()?.[1] || null : null;
    const last = p.history[p.history.length - 1];
    p.today_change = last?.day === today ? last.rating - last.from : 0;
  }
  return { players, leagues, past: past.reverse(), current: awardsOf(statsOf(now), classOf, sizes), today, week: mondayOf(now), ends: `${mondayOf(now + 1)}T00:00:00+05:00` };
}

// --- The one copy in memory ---
let kept = null;
let keptKey = '';
let building = null;

async function build() {
  const today = await todayHere();
  const [{ rows: students }, tries, { rows: duels }] = await Promise.all([
    query("SELECT id, name, coalesce(class_name, '') AS class_name FROM users WHERE role = 'student' AND status = 'approved' AND coalesce(grade, 9) >= 9 ORDER BY id"),
    triesOf(null),
    query(`SELECT id, subject_id, challenger_id, opponent_id, result, extract(epoch FROM settled_at)::float * 1000 AS ms, to_char(settled_at AT TIME ZONE '${ZONE}', 'YYYY-MM-DD') AS day
             FROM duels WHERE result IN ('challenger', 'opponent', 'draw') ORDER BY settled_at, id`),
  ]);
  return replay({ students, tries, duels, today });
}

const keyNow = async () => (await query(
  `SELECT (SELECT concat_ws('|', count(*), max(id), sum(awarded), count(*) FILTER (WHERE marked_by = 'waiting'), max(checked_at)) FROM attempts) AS a,
          (SELECT concat_ws('|', count(*), max(settled_at)) FROM duels WHERE settled_at IS NOT NULL) AS d,
          (SELECT concat_ws('|', count(*), max(results_released_at)) FROM assignments WHERE results_released_at IS NOT NULL) AS m,
          (SELECT concat_ws('|', count(*), sum(mark)) FROM mock_answers) AS k,
          (SELECT md5(string_agg(concat_ws('|', id, name, class_name), ',' ORDER BY id)) FROM users WHERE role = 'student' AND status = 'approved' AND coalesce(grade, 9) >= 9) AS u,
          to_char(now() AT TIME ZONE '${ZONE}', 'YYYY-MM-DD') AS day`)).rows.map((r) => Object.values(r).join('~'))[0];

export async function arena() {
  await settleDuels();
  const key = await keyNow();
  if (key === keptKey) return kept;
  if (building?.key !== key) {
    const mine = { key };
    mine.done = build().then((s) => { kept = s; keptKey = key; return s; }).finally(() => { if (building === mine) building = null; });
    building = mine;
  }
  return building.done;
}

// Why a student has this place: every day of this week in parts, the lines of the league, and the last rating changes.
export async function why(userId) {
  const s = await arena();
  const p = s.players.get(userId);
  if (!p) return null;
  const list = s.leagues[p.league];
  const me = list.find((x) => x.id === userId);
  const ahead = [...list].reverse().find((x) => x.points > me.points);
  const line = lines(list);
  return {
    name: p.name, league: LEAGUES[p.league], place: me.place, of: list.length, points: me.points, go: me.go, equal: list.filter((x) => x.points === me.points).length - 1,
    up: p.league < LEAGUES.length - 1 ? line.up : null, stay: p.league > 0 ? line.stay : null, ahead: ahead ? { name: s.players.get(ahead.id).name, points: ahead.points } : null,
    days: [...p.days].filter(([day]) => mondayOf(weekOf(day)) === s.week).sort().map(([day, parts]) => ({ day, ...parts, duels: parts.duels * DUEL_POINTS, ...dayPoints(parts) })),
    rating: p.rating, new: p.new, log: p.log.map(({ other, ...x }) => (other ? { ...x, name: s.players.get(other).name } : x)),
  };
}

// The name, rating and title of a student, as shown in every list.
export const card = (p) => ({ id: p.id, name: p.name, class_name: p.class_name, rating: p.rating, new: p.new, title: p.title, league: p.league });

// What one answer changed: the rating, and who was passed in the league.
export async function changeFrom(userId, attemptId) {
  const s = await arena();
  const p = s.players.get(userId);
  if (!p) return null;
  const list = s.leagues[p.league];
  const me = list.find((x) => x.id === userId);
  const gave = p.gave.get(attemptId);
  const parts = gave && p.days.get(gave.day);
  const counted = gave ? dayPoints(parts).points - dayPoints({ ...parts, [gave.part]: parts[gave.part] - gave.by }).points : 0;
  const passed = counted > 0 ? list.filter((x) => x.id !== userId && x.points > 0 && x.points >= me.points - counted && x.points < me.points) : [];
  return {
    change: p.changes.get(attemptId) ?? null, rating: p.rating, new: p.new, needs: Math.max(0, SETTLED - p.answers),
    league: LEAGUES[p.league], place: me.place, go: me.go, points: me.points, counted, why: gave?.part || null, full_day: dayPoints(p.days.get(s.today) || NOTHING).raw >= DAY_CAP,
    passed: passed.map((x) => s.players.get(x.id).name).slice(-3), day_needs: DAY_NEEDS,
  };
}
