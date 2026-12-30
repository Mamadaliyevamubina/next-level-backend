// The checker for Maths answers (src/maths.js). Needs no server: node test/maths.mjs
import fs from 'node:fs';
import { checkBox, checkNumbers, markNumbers, writeAnswer } from '../src/numbers.js';
import { mathml } from '../src/maths.js';

let fails = 0;
const is = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) { fails += 1; console.log(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } };
const box = (kind, accept, more = {}) => ({ name: 'x', unit: '', maths: true, kind, accept, ...more });
const all = (b, rows) => rows.forEach(([v, want = 'right']) => is(`${JSON.stringify(b.accept)} ← ${v}`, checkBox(b, { value: v }).state, want));

all(box('number', [{ v: '1/2' }]), [['0.5'], ['1/2'], ['2/4'], ['.5'], ['0,5'], ['50%'], ['½'], ['-1/2', 'sign'], ['5', 'power'], ['1/3', 'wrong'], ['half', 'unread'], ['', 'empty']]);
all(box('number', [{ v: '5/33' }]), [['0.152'], ['0.1515'], ['10/66'], ['0.15', 'rounded'], ['0.153', 'wrong']]);
all(box('number', [{ v: '149' }, { min: 148.7, max: 148.9 }], { unit: 'g' }), [['149'], ['148.74'], ['149 g'], ['148', 'wrong'], ['150', 'wrong']]);
all(box('number', [{ v: '8.09' }, { min: 8.094, max: 8.095 }]), [['8.09'], ['8.0941'], ['8.1', 'rounded'], ['8', 'rounded'], ['80.9', 'power']]);
all(box('number', [{ v: '26122' }]), [['26122'], ['26 122'], ['26,122'], ['$26,122'], ['x = 26122'], ['26100', 'wrong']]);
all(box('number', [{ v: '20/7' }]), [['2 6/7'], ['20/7'], ['2.86'], ['2 6 / 7'], ['26/7', 'wrong']]);
all(box('number', [{ v: '88' }], { unit: 'cm²' }), [['88'], ['88 cm²'], ['88cm^2'], ['11*8'], ['87.9', 'wrong']]);
all(box('expression', [{ e: '15t^8' }], { form: true }), [['15t^8'], ['15t⁸'], ['15 t^8'], ['15 × t^8'], ['3t^2 * 5t^6', 'form'], ['15t^7', 'wrong'], ['15', 'wrong'], ['hello!', 'unread']]);
all(box('expression', [{ e: '(x – 2)(5 – a)' }], { form: true }), [['(5-a)(x-2)'], ['(a-5)(2-x)', 'form'], ['5x - 10 - ax + 2a', 'form'], ['(x-2)(5+a)', 'wrong']]);
all(box('expression', [{ e: '(x – 2)/5' }]), [['(x-2)/5'], ['x/5 - 2/5'], ['0.2(x-2)'], ['x-2/5', 'wrong'], ['y = (x-2)/5']]);
all(box('expression', [{ e: '(–2x + 31)' }]), [['-2x+31'], ['31-2x'], ['y = 31 - 2x'], ['2x + 31', 'wrong']]);
all(box('expression', [{ e: 'y = –2x + 31' }]), [['y = 31 - 2x'], ['y + 2x = 31'], ['2y = 62 - 4x'], ['y = 2x + 31', 'wrong']]);
all(box('expression', [{ e: 'x ⩾ 3' }]), [['x >= 3'], ['x ≥ 3'], ['3 <= x'], ['x => 3'], ['x > 3', 'wrong'], ['x <= 3', 'wrong']]);
all(box('expression', [{ e: '–2 < x ⩽ 5' }]), [['-2 < x <= 5'], ['5 >= x > -2'], ['-2 <= x <= 5', 'wrong']]);
all(box('expression', [{ e: '(9, –7)' }]), [['(9, -7)'], ['9, -7'], ['(9; -7)'], ['( 9 , -7 )'], ['(-7, 9)', 'wrong']]);
all(box('expression', [{ e: '(24; –9)' }]), [['(24, -9)'], ['24, -9'], ['(24, 9)', 'wrong']]);
all(box('expression', [{ e: '11, 5, 1' }]), [['11, 5, 1'], ['11 5 1', 'unread'], ['1, 5, 11', 'form'], ['11,5', 'wrong']]);
all(box('expression', [{ e: '2.6 × 10⁴' }], { form: true }), [['2.6 x 10^4'], ['2.6 × 10⁴'], ['2.6*10^4'], ['26000', 'form'], ['26 x 10^3', 'form'], ['2.6 x 10^5', 'wrong']]);
all(box('expression', [{ e: '6/13' }], { form: true }), [['6/13'], ['12/26', 'form'], ['0.4615', 'wrong']]);
all(box('expression', [{ e: '3√(2)' }], { form: true }), [['3√2'], ['3sqrt(2)'], ['√18', 'form']]);
all(box('expression', [{ e: '2² × 3 × 5' }], { form: true }), [['2^2 x 3 x 5'], ['2^2 × 3 × 5'], ['3*5*2^2'], ['60', 'form'], ['2*2*3*5', 'form']]);
all(box('expression', [{ e: '9π' }]), [['9π'], ['9pi'], ['28.3', 'wrong']]);
all(box('expression', [{ e: '1/5 (a + 8c)' }]), [['1/5(a+8c)'], ['(a+8c)/5'], ['1/5a + 8/5c'], ['a/5+8c/5']]);
all(box('words', [{ w: 'rhombus' }]), [['Rhombus'], ['a rhombus'], ['It is a rhombus.', 'right'], ['kite', 'unread']]);

const key = { full: true, boxes: [box('number', [{ v: '88' }])] };
const text = (working, value) => writeAnswer(key.boxes, { working, values: [{ value }] });
is('right', markNumbers(key, text('', '88'), 2)?.mark, 2);
is('wrong, no working', markNumbers(key, text('', '80'), 2)?.mark, 0);
is('wrong, but the scheme gives marks for some wrong answers', markNumbers({ ...key, part: true }, text('', '80'), 2), null);
is('wrong with working: somebody reads it', markNumbers(key, text('(10+12)*8', '176'), 2), null);
is('shown as maths', mathml('(x+1)/2'), '<math><mrow><mfrac><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><mrow><mn>2</mn></mrow></mfrac></mrow></math>');
is('only known tags come out', mathml('<img src=x>'), null);

const one = (a) => a.v ?? a.e ?? a.w ?? String((a.min + a.max) / 2);
// Every answer in the question banks is right when it is written as the mark scheme prints it
let n = 0;
for (const p of [2, 4]) {
  const file = new URL(`../seed/maths-paper${p}.json`, import.meta.url);
  if (!fs.existsSync(file)) continue;
  for (const q of JSON.parse(fs.readFileSync(file, 'utf8')).items.filter((x) => x.answer_key)) {
    const { boxes } = q.answer_key;
    const values = boxes.map((b) => ({ value: b.roots ? b.roots.map(([a]) => one(a)).reverse().join(' and ') : one(b.accept[0]) }));
    is(`${q.id} ${JSON.stringify(values)}`, checkNumbers(q.answer_key, writeAnswer(boxes, { working: 'w', values })).states, boxes.map(() => 'right'));
    n += 1;
  }
}
console.log(fails ? `${fails} FAILED` : `All maths checks passed (${n} questions from the question bank).`);
process.exit(fails ? 1 : 0);
