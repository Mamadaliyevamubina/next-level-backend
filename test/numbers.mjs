// The checker for numbers and units (src/numbers.js). Needs no server: node test/numbers.mjs
import fs from 'node:fs';
import { checkBox, checkNumbers, losesMark, markNumbers, readAnswer, writeAnswer } from '../src/numbers.js';

let fails = 0;
const is = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) { fails += 1; console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } };
const box = (...accept) => ({ name: 'x', unit: '', accept: accept.map(([v, u]) => (Array.isArray(v) ? { min: v[0], max: v[1], u } : { v, u })) });
const all = (b, rows) => rows.forEach(([v, u, want = 'right']) => is(`${v} ${u}`, checkBox(b, { value: v, unit: u }).state, want));

all(box(['0.077', 'kg'], ['77', 'g']), [
  ['0.0765', 'kg'], ['0.0765306', 'Kg'], ['0,077', 'kg'], ['77', 'grams'], ['0.077 kg', ''], ['7.7 x 10^-2', 'kg'], ['7.7×10⁻²', 'kg'], ['7.7e-2', 'kg'],
  ['0.08', 'kg', 'rounded'], ['0.077', '', 'no-unit'], ['0.077', 'N', 'wrong-unit'], ['0.77', 'kg', 'power'], ['-0.077', 'kg', 'sign'],
  ['0.05', 'kg', 'wrong'], ['3/4', 'kg', 'unread'], ['', 'kg', 'empty'], ['0.077', 'blob', 'unit-unread']]);
all(box(['5.9', 'm / s']), [['5.94', 'm/s'], ['5.9', 'm s-1'], ['5.9', 'ms⁻¹'], ['5.9', 'metres per second'], ['21.24', 'km/h'], ['5.9', 'm/s2', 'wrong-unit']]);
all(box(['4.1', 'm / s²']), [['4.1', 'm/s^2'], ['4.1', 'm/s2'], ['4.1', 'ms-2'], ['4.1', 'N/kg'], ['4.1', 'm/s', 'wrong-unit']]);
all(box(['0.51', 'J / (g °C)']), [['0.51', 'J/g°C'], ['510', 'J/(kg °C)'], ['510', 'J/kg/K'], ['510', 'J kg-1 K-1']]);
all(box(['2.2e7', 'N m']), [['22 000 000', 'Nm'], ['22,000,000', 'N m'], ['2.2e7', 'J', 'wrong-unit']]);
all(box(['0.056', 'Ns']), [['0.056', 'kg m/s'], ['0.056', 'N s']]);
all(box(['0.54', 'kW'], ['540', 'W']), [['540', 'watts'], ['540', 'J/s'], ['0.54', 'kw']]);
all(box(['3000', '']), [['3000', ''], ['3000', 'turns'], ['3000', 'V', 'wrong-unit']]);
all(box(['0.32', ''], ['32', '%']), [['32', '%'], ['0.32', '']]);
all(box(['2.5e-18', 'per second']), [['2.5 x 10^-18', 's-1'], ['2.5e-18', '1/s'], ['2.5e-18', '/s']]);
all(box(['200', 'cm³']), [['200', 'cm3'], ['0.0002', 'm³'], ['200', 'cm', 'wrong-unit']]);
all(box(['42', '°']), [['41.8', 'degrees'], ['42', '°C', 'wrong-unit'], ['42', '', 'no-unit']]);
all(box([[1.2, 1.8], 'm / s²']), [['1.5', 'm/s²'], ['1.9', 'm/s²', 'wrong']]);
all(box(['53', 'Ω']), [['53', 'ohms'], ['0.053', 'kΩ'], ['53', 'V/A']]);

// The text that is saved
const key = { full: true, boxes: [box(['0.077', 'kg'])] };
const text = (working, value, unit) => writeAnswer(key.boxes, { working, values: [{ value, unit }] });
is('text comes back the same', readAnswer(key.boxes, text('m = W / g \n', '0.07 ', ' k')), { working: 'm = W / g \n', values: [{ value: '0.07 ', unit: ' k' }], plain: false });
is('an empty answer is empty', text('', '', ''), '');
is('ordinary text stays', readAnswer(key.boxes, 'It is 5').plain, true);
// The mark without AI
is('right, no working', markNumbers(key, text('', '0.077', 'kg'), 2)?.mark, 2);
is('right, working needed but missing', markNumbers(key, text('', '0.077', 'kg'), 2, 'Show your working.'), null);
is('right number, no unit, no working', markNumbers(key, text('', '0.077', ''), 2)?.mark, 1);
is('wrong, no working', markNumbers(key, text('', '5', 'kg'), 2)?.mark, 0);
is('wrong with working: somebody reads it', markNumbers(key, text('m = W/g', '5', 'kg'), 2), null);
is('right, but the question also asks for a reason', markNumbers({ ...key, full: false }, text('a', '0.077', 'kg'), 2), null);
is('wrong unit always loses a mark', losesMark(key, text('m = 0.75 / 9.8 = 0.077 kg', '0.077', 'N')), true);
is('missing unit, nowhere in the working', losesMark(key, text('m = 0.75 / 9.8', '0.077', '')), true);
is('missing unit, but the working shows it', losesMark(key, text('m = 0.75 / 9.8 = 0.077 kg', '0.077', '')), false);
is('right answer loses nothing', losesMark(key, text('m = W / g', '0.077', 'kg')), false);

// Every answer in the question bank is right when it is written as the mark scheme prints it
const items = ['physics-paper4', 'physics-alevel-paper2', 'physics-alevel-paper4'].flatMap((f) => JSON.parse(fs.readFileSync(new URL(`../seed/${f}.json`, import.meta.url), 'utf8')).items);
let n = 0;
for (const q of items.filter((x) => x.answer_key)) {
  const { boxes } = q.answer_key;
  boxes[0].accept.forEach((_, i) => {
    const values = boxes.map((b) => { const a = b.accept[Math.min(i, b.accept.length - 1)]; return { value: a.v ?? String((a.min + a.max) / 2), unit: a.u }; });
    is(q.id, checkNumbers(q.answer_key, writeAnswer(boxes, { working: 'w', values })).states, boxes.map(() => 'right'));
    n += 1;
  });
}
console.log(fails ? `${fails} FAILED` : `All number checks passed (${n} answers from the question bank).`);
process.exit(fails ? 1 : 0);
