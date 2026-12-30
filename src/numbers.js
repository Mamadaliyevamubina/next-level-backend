// Checks an answer that is a number with a unit (Physics calculations) without AI, by Cambridge's rules:
// - the answer must round to the one in the mark scheme (0.0765 is right for 0.077; 0.08 is not),
// - a missing or wrong unit loses the final mark, but the same amount in another unit is right (77 g = 0.077 kg).
// The same file is in both repositories: src/numbers.js (server) and client/src/lib/numbers.js (website).
//
// A question's answer_key: { full, boxes: [{ name, unit, accept: [{ v: "0.077", u: "kg", opt } or { min, max, u, opt }] }] }
//   unit: printed on the paper, so the student does not write it.  opt: the scheme does not ask for the unit.
//   part: the scheme gives marks for some wrong final answers.  maths: a Maths answer, checked by maths.js.
//   full: right boxes earn every mark. Without it the marks also need something else (a reason, a tangent).

import { checkMaths } from './maths.js';

const SUPER = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '' };
const plain = (s) => String(s ?? '').replace(/[⁰¹²³⁴-⁹⁻⁺]+/g, (m) => `^${[...m].map((c) => SUPER[c]).join('')}`).replace(/[−–—]/g, '-').trim();

// "2.6 x 10^4", "2.6e4", "26 000", "26,000", "0,5" → number, or null when it is not one plain number.
export function readNumber(text) {
  let s = plain(text).replace(/\s*(?:[x×*·]|\btimes\b)\s*10\s*(?:\^|\*\*)?\s*\(?\s*([+-]?\d+)\s*\)?$/i, 'e$1').replace(/^10\^\(?([+-]?\d+)\)?$/, '1e$1');
  s = s.replace(/(\d)\s*e\s*([+-]?\d+)$/i, '$1e$2');
  s = s.replace(/(\d)[ \u00a0\u202f](?=\d{3}(?!\d))/g, '$1');
  if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?(e|$)/i.test(s) && !/^[+-]?0,/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  return /^[+-]?\s*(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s) ? Number(s.replace(/\s/g, '')) : null;
}

// ---------- units ----------
// Each unit: how many of the base units kg, m, s, A, K (and °, counts) it is, and its size.
const BASE = ['kg', 'm', 's', 'A', 'K', 'deg', 'count'];
const dim = (o) => BASE.map((b) => o[b] || 0);
const UNITS = {
  g: [1e-3, { kg: 1 }], m: [1, { m: 1 }], s: [1, { s: 1 }], A: [1, { A: 1 }], K: [1, { K: 1 }], '°C': [1, { K: 1 }],
  N: [1, { kg: 1, m: 1, s: -2 }], J: [1, { kg: 1, m: 2, s: -2 }], W: [1, { kg: 1, m: 2, s: -3 }], Pa: [1, { kg: 1, m: -1, s: -2 }],
  C: [1, { A: 1, s: 1 }], V: [1, { kg: 1, m: 2, s: -3, A: -1 }], Ω: [1, { kg: 1, m: 2, s: -3, A: -2 }], Hz: [1, { s: -1 }],
  Bq: [1, { s: -1 }], min: [60, { s: 1 }], h: [3600, { s: 1 }], day: [86400, { s: 1 }], year: [31557600, { s: 1 }],
  ly: [9.46e15, { m: 1 }], '°': [1, { deg: 1 }], count: [1, { count: 1 }], '%': [0.01, {}], t: [1000, { kg: 1 }],
};
const PREFIXED = new Set(['g', 'm', 's', 'A', 'N', 'J', 'W', 'Pa', 'C', 'V', 'Ω', 'Hz', 'Bq']);
const PREFIX = { G: 1e9, M: 1e6, k: 1e3, c: 1e-2, d: 1e-1, m: 1e-3, μ: 1e-6, n: 1e-9 };
const SYMBOLS = {};
for (const [name, [size, d]] of Object.entries(UNITS)) {
  SYMBOLS[name] = { size, dim: dim(d) };
  if (PREFIXED.has(name)) for (const [p, k] of Object.entries(PREFIX)) if (!(('cd'.includes(p)) && name !== 'm')) SYMBOLS[p + name] = { size: size * k, dim: dim(d) };
}
const NAMES = Object.keys(SYMBOLS).sort((a, b) => b.length - a.length);
const WORDS = [
  [/\bper\s?cent(age)?\b/gi, '%'], [/\blight[- ]?years?\b/gi, 'ly'], [/\bper\b/gi, '/'], [/\bsquared\b/gi, '^2'], [/\bcubed\b/gi, '^3'],
  [/\b(degrees?|deg)\s*(celsius|centigrade|c)\b/gi, '°C'], [/\b(celsius|centigrade)\b/gi, '°C'], [/\bdegrees?\b|\bdeg\b/gi, '°'],
  [/\b(kilo|mega|giga|milli|micro|nano|centi)?(grams?|met(?:re|er)s?|seconds?|amp(?:ere)?s?|newtons?|joules?|watts?|pascals?|coulombs?|volts?|ohms?|hertz)\b/gi, (m, p, u) => {
    const pre = { kilo: 'k', mega: 'M', giga: 'G', milli: 'm', micro: 'μ', nano: 'n', centi: 'c' }[(p || '').toLowerCase()] || '';
    const key = u.toLowerCase();
    return ` ${pre}${{ g: 'g', m: 'm', s: 's', a: 'A', n: 'N', j: 'J', w: 'W', p: 'Pa', c: 'C', v: 'V', o: 'Ω', h: 'Hz' }[key[0]]} `;
  }],
  [/\bkelvins?\b/gi, 'K'], [/\b(minutes?|mins?)\b/gi, 'min'], [/\b(hours?|hrs?)\b/gi, 'h'], [/\bsecs?\b/gi, 's'], [/\bdays?\b/gi, 'day'], [/\b(years?|yrs?)\b/gi, 'year'],
  [/\bcounts?\b/gi, 'count'], [/\bamps?\b/gi, 'A'], [/\bmetric tonnes?\b|\btonnes?\b/gi, 't'],
];
// Written with the wrong capitals: Cambridge accepts these when the meaning is clear.
const LOOSE = { kg: 'kg', n: 'N', j: 'J', w: 'W', pa: 'Pa', v: 'V', a: 'A', hz: 'Hz', kn: 'kN', kj: 'kJ', kw: 'kW', kpa: 'kPa', kwh: 'kWh', khz: 'kHz', kv: 'kV', km: 'km', cm: 'cm', mm: 'mm', m: 'm', s: 's', h: 'h', g: 'g', k: 'K', c: 'C', nm: 'nm', ns: 'Ns', kgm: 'kgm', ohm: 'Ω' };

function symbolsIn(chunk) {
  const out = [];
  let s = chunk;
  while (s) {
    const name = NAMES.find((n) => s.startsWith(n));
    if (!name) return null;
    out.push(name);
    s = s.slice(name.length);
  }
  return out;
}

// "kg m / s", "kgm/s", "J/(kg °C)", "m s-1", "newtons" → { size, dim, alone }, {} for no unit, or null when it cannot be read.
export function readUnit(text) {
  let s = plain(text).replace(/[µ]/g, 'μ').replace(/[Ω]/g, 'Ω').replace(/º|˚/g, '°').replace(/℃/g, '°C').replace(/\.$/, '');
  if (!s) return {};
  for (const [re, to] of WORDS) s = s.replace(re, to);
  s = s.replace(/°\s+C/g, '°C').replace(/\^\s*\(?\s*([+-]?\d+)\s*\)?/g, '^$1').replace(/\bms(\^?-[12])\b/g, 'm s$1');
  s = s.replace(/([A-Za-zΩ°%])(-?\d)/g, '$1^$2').replace(/[·*×.]/g, ' ').trim();
  s = s.replace(/^1\s*(?=\/)/, '').replace(/\bK(?=(?:g|m|N|J|W|Pa|V|Hz|Ω|Wh)\b)/g, 'k');
  if (/^\d/.test(s)) return null;
  const total = { size: 1, dim: BASE.map(() => 0) };
  const names = [];
  let sign = 1;
  let inBracket = false;
  for (const token of s.match(/\/|\(|\)|\^[+-]?\d+|[^\s/()^]+/g) || []) {
    if (token === '/') { sign = -1; continue; }
    if (token === '(') { inBracket = true; continue; }
    if (token === ')') { inBracket = false; sign = 1; continue; }
    if (token[0] === '^') {
      const last = names[names.length - 1];
      if (!last) return null;
      const extra = Number(token.slice(1)) - 1;
      total.size *= last.unit.size ** (last.sign * extra);
      total.dim = total.dim.map((v, i) => v + last.unit.dim[i] * last.sign * extra);
      last.power = extra + 1;
      continue;
    }
    const found = symbolsIn(token) || (LOOSE[token.toLowerCase()] && symbolsIn(LOOSE[token.toLowerCase()]));
    if (!found) return null;
    for (const name of found) {
      const unit = SYMBOLS[name];
      total.size *= unit.size ** sign;
      total.dim = total.dim.map((v, i) => v + unit.dim[i] * sign);
      names.push({ name, unit, sign, power: 1 });
    }
  }
  if (inBracket || !names.length && sign === 1) return null;
  total.alone = names.length === 1 && names[0].power === 1 && names[0].sign === 1 ? names[0].name : null;
  total.names = names.map((n) => n.name);
  return total;
}

// How many times bigger the student's unit is than the expected one; null when they do not measure the same thing.
function ratio(given, expected) {
  const a = given.dim ? given : { size: 1, dim: BASE.map(() => 0) };
  const b = expected.dim ? expected : { size: 1, dim: BASE.map(() => 0) };
  if (a.dim.some((v, i) => Math.abs(v - b.dim[i]) > 1e-9)) return null;
  // 20 °C is not 20 K, although a change of 20 °C is a change of 20 K inside "J/(kg °C)".
  if ((a.alone === '°C') !== (b.alone === '°C') && (a.alone === 'K' || b.alone === 'K')) return null;
  // A moment is in N m, never in J.
  if (b.names?.includes('N') && b.names.includes('m') && b.names.length === 2 && a.names?.some((n) => /J$/.test(n))) return null;
  return a.size / b.size;
}

// ---------- comparing ----------
// Whole numbers that end in zeros, and one-figure answers, count as two significant figures.
function halfStep(text) {
  const [mantissa, power = '0'] = plain(text).toLowerCase().replace(/\s/g, '').replace(/^[+-]/, '').split('e');
  const digits = mantissa.replace('.', '').replace(/^0+/, '');
  const figures = Math.max(2, mantissa.includes('.') ? digits.length : digits.replace(/0+$/, '').length);
  const value = Math.abs(Number(mantissa));
  return value ? 0.5 * 10 ** (Math.floor(Math.log10(value) + 1e-12) - figures + 1 + Number(power)) : 1e-9;
}
const close = (value, a) => {
  if (a.min !== undefined) return value >= Number(a.min) * (1 - 1e-9) && value <= Number(a.max) * (1 + 1e-9);
  const key = Number(a.v);
  return Math.abs((a.sign ? Math.abs(value) : value) - key) <= halfStep(a.v) * (1 + 1e-6);
};

// One box: { value: "0.0765", unit: "kg" } → { state, value }.
// state: right | empty | unread (not one number) | unit-unread | no-unit | wrong-unit | power (of ten) | sign | rounded | wrong
export function checkBox(box, given) {
  if (box.maths) return checkMaths(box, given);
  const raw = String(given?.value ?? '').trim();
  if (!raw) return { state: 'empty' };
  let text = raw;
  let unitText = String(given.unit ?? '').trim();
  if (readNumber(text) === null) {
    // The unit was typed into the number box: "0.077 kg".
    const m = plain(raw).match(/^([+-]?[\d.,\s]+(?:(?:e|\s*[x×*]\s*10\s*\^?)\s*[+-]?\d+)?)\s*([^\d\s].*)$/i);
    if (m && !/^\/\s*\d/.test(m[2]) && readNumber(m[1]) !== null) { text = m[1]; unitText = unitText || m[2]; }
  }
  const value = readNumber(text);
  if (value === null) return { state: 'unread' };
  const sameNumber = box.accept.some((a) => close(value, a));
  if (box.unit) {
    if (sameNumber) return { state: 'right', value };
  } else {
    const unit = readUnit(unitText);
    const noUnitNeeded = box.accept.every((a) => !a.u);
    if (noUnitNeeded) {
      // "3000 turns", "7 cells": a word is fine, but a real unit is not.
      if (sameNumber) return { state: unit?.dim && unitText !== '%' ? 'wrong-unit' : 'right', value };
    } else if (unit === null) {
      if (sameNumber) return { state: 'unit-unread', value };
    } else if (!unit.dim) {
      if (box.accept.some((a) => (!a.u || a.opt) && close(value, a))) return { state: 'right', value };
      if (sameNumber) return { state: 'no-unit', value };
    } else {
      const sizes = box.accept.map((a) => ({ a, r: ratio(unit, readUnit(a.u || '')) })).filter((x) => x.r !== null);
      if (sizes.some(({ a, r }) => close(value * r, a))) return { state: 'right', value };
      if (sameNumber) return { state: 'wrong-unit', value };
      const off = sizes.map(({ a, r }) => miss(value * r, a)).find((s) => s !== 'wrong');
      return { state: off || 'wrong', value };
    }
  }
  return { state: box.accept.map((a) => miss(value, a)).find((s) => s !== 'wrong') || 'wrong', value };
}
function miss(value, a) {
  if (close(-value, a)) return 'sign';
  if (a.min === undefined && value) {
    for (let k = 1; k <= 9; k += 1) if (close(value * 10 ** k, a) || close(value / 10 ** k, a)) return 'power';
    const key = Number(a.v);
    if (key && Number(value.toPrecision(1)) === value && Number(key.toPrecision(1)) === value) return 'rounded';
  }
  return 'wrong';
}

// ---------- the answer as text ----------
// Answers are saved as plain text, so that teachers, the AI and the website's history can all read them:
//   Working:
//   m = W / g = 0.75 / 9.8
//
//   Final answer:
//   mass = 0.077 kg
const HEAD = 'Final answer:';
const GAP = '\u2002'; // between number and unit: looks like a space, but nobody types it
const lineName = (box) => box.name.replace(/\s+/g, ' ').trim();
export function writeAnswer(boxes, { working = '', values = [] }) {
  const lines = boxes.map((b, i) => {
    const v = values[i] || {};
    const value = String(v.value ?? '').replace(/\n/g, ' ');
    const unit = b.unit || String(v.unit ?? '').replace(/\n/g, ' ');
    return value.trim() || (!b.unit && unit.trim()) ? `${lineName(b)} = ${value}${unit ? `${GAP}${unit}` : ''}` : `${lineName(b)} =`;
  });
  // Asked of the boxes, not of the lines: somebody who types "x =" on the way to "x = 5" must not lose it.
  const empty = boxes.every((b, i) => !String(values[i]?.value ?? '').trim() && (b.unit || !String(values[i]?.unit ?? '').trim()));
  if (!working.trim() && empty) return working;
  return `Working:\n${working}\n\n${HEAD}\n${lines.join('\n')}`;
}
export function readAnswer(boxes, text) {
  const s = String(text || '');
  const at = s.lastIndexOf(`\n${HEAD}\n`);
  if (at < 0) return { working: s.replace(/^Working:\n/, ''), values: boxes.map(() => ({ value: '', unit: '' })), plain: Boolean(s.trim()) };
  const working = s.slice(0, at).replace(/^Working:\n/, '').replace(/\n$/, '');
  const lines = s.slice(at + HEAD.length + 2).split('\n');
  const values = boxes.map((b, i) => {
    const rest = (lines[i] || '').startsWith(`${lineName(b)} =`) ? lines[i].slice(lineName(b).length + 2).replace(/^ /, '') : '';
    const bar = rest.indexOf(GAP);
    return bar < 0 ? { value: rest, unit: '' } : { value: rest.slice(0, bar), unit: b.unit ? '' : rest.slice(bar + 1) };
  });
  return { working, values, plain: false };
}

const SAY = {
  empty: 'You did not write a final answer.',
  unread: 'Write the final answer as one number, for example 0.077 or 2.6 x 10^4.',
  'unit-unread': 'The number is right, but the unit is not clear.',
  'no-unit': 'The number is right, but the unit is missing.',
  'wrong-unit': 'The number is right, but the unit is wrong.',
  power: 'The digits are right, but the size is wrong by a power of 10. Check your units (cm or m, g or kg, minutes or seconds) and the power of 10.',
  sign: 'The size is right. Check the sign: plus or minus.',
  rounded: 'You rounded too much. Give at least 2 significant figures.',
  form: 'The final answer is equal to the right one. Check that it is in the form that the question asks for.',
  wrong: 'The final answer is not right.',
};
const SAY_MATHS = {
  unread: 'The checker could not read the final answer.',
  power: 'The digits are right, but the size is wrong by a power of 10.',
  rounded: 'You rounded too much. Give 3 significant figures, or what the question asks for.',
};

// The whole answer → { right, states, notes }. notes explain what is wrong without giving the answer away.
export function checkNumbers(key, text) {
  const { values, working, plain: isPlain } = readAnswer(key.boxes, text);
  const results = key.boxes.map((b, i) => checkBox(b, values[i]));
  const many = key.boxes.length > 1;
  return {
    right: results.every((r) => r.state === 'right'), working, isPlain, states: results.map((r) => r.state),
    notes: results.map((r, i) => (r.state === 'right' ? null : `${many ? `${key.boxes[i].name}: ` : ''}${(key.boxes[i].maths && SAY_MATHS[r.state]) || SAY[r.state]}`)).filter(Boolean),
  };
}

// Full marks are impossible when a final answer is wrong or has the wrong unit. A missing unit is fine only when the
// working gives the complete answer, such as "= 0.077 kg".
export function losesMark(key, text) {
  const { values, working } = readAnswer(key.boxes, text);
  return key.boxes.some((b, i) => {
    const { state } = checkBox(b, values[i]);
    if (state === 'no-unit') return !working.split(/[=\n]/).some((part) => checkBox(b, { value: part.trim(), unit: '' }).state === 'right');
    return ['empty', 'power', 'sign', 'rounded', 'wrong', 'wrong-unit'].includes(state);
  });
}

// The mark when the rules alone settle it → { mark, note }, or null when somebody has to read the working.
export function markNumbers(key, text, marks, prompt = '') {
  if (!key?.boxes?.length) return null;
  const r = checkNumbers(key, text);
  if (r.isPlain) return null; // written as ordinary text, not in the boxes
  const worked = Boolean(r.working.trim());
  if (r.right) return key.full && (worked || !/show (all )?your working/i.test(prompt)) ? { mark: marks, note: key.boxes[0].maths ? 'Right final answer.' : 'Right number and right unit.' } : null;
  if (!key.full || worked || key.boxes.length > 1) return null;
  // One number and no working. The right number without its unit shows the method, so it loses only the last mark.
  const state = r.states[0];
  if (['unread', 'unit-unread', 'form'].includes(state)) return null;
  if (key.part || (key.boxes[0].maths && state === 'rounded')) return null;
  return { mark: ['no-unit', 'wrong-unit'].includes(state) ? marks - 1 : 0, note: r.notes[0] + (marks > 1 ? ' Write your working: it can earn marks even when the final answer is wrong.' : '') };
}
