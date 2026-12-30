// Reads and compares Maths answers without AI: numbers, fractions, powers, roots, algebra, coordinates, vectors, lists and
// inequalities. 1/2 = 0.5, 2(x + 3) = 2x + 6, 3 < x is x > 3. Used by numbers.js for boxes that have `maths`.
// The same file is in both repositories: src/maths.js (server) and client/src/lib/maths.js (website).
//
// A box: { name, unit, maths: true, kind, accept, form }
//   kind 'number': accept [{ v: '88' } or { min, max }].  kind 'expression': accept [{ e: '15t^8' }].
//   kind 'words': accept [{ w: 'rhombus' }].
//   form: the question asks for one form (simplify, factorise, standard form), so an equal answer that is written in
//   another way is not settled here: somebody has to look at it.

const SUPER = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+', ⁿ: 'n' };
const FUNCTIONS = ['sin', 'cos', 'tan', 'sqrt', 'cbrt', 'log'];

export function tidy(text) {
  return String(text ?? '')
    .replace(/[⁰¹²³⁴-⁹⁻⁺ⁿ]+(?=√)/g, (m) => `root${[...m].map((c) => SUPER[c]).join('')}`)
    .replace(/[⁰¹²³⁴-⁹⁻⁺ⁿ]+/g, (m) => `^(${[...m].map((c) => SUPER[c]).join('')})`)
    .replace(/[−–—‒]/g, '-').replace(/[×·∙]/g, '*').replace(/÷/g, '/').replace(/[⩽≤]|=</g, '<=').replace(/[⩾≥]|=>/g, '>=')
    .replace(/\*\*/g, '^').replace(/[[{]/g, '(').replace(/[\]}]/g, ')').replace(/½/g, ' 1/2').replace(/¼/g, ' 1/4').replace(/¾/g, ' 3/4')
    .replace(/(?<![a-z])pi(?![a-z])/gi, 'π').replace(/(?<![a-z])theta(?![a-z])/gi, 'θ').replace(/(\d)\s*[xX]\s*10\s*(?=\^|e)/g, '$1*10')
    .replace(/(\d)[ \u00a0\u2009\u202f](?=\d{3}(?!\d))/g, '$1').trim();
}

// ---------- reading ----------
function tokens(s) {
  const out = [];
  const re = /\s*(?:(\d+\.?\d*|\.\d+)|(root\d+√|√)|([a-zA-Zπθαβλμ]+)|(<=|>=|[-+*/^()=<>,;%°′']))/y;
  let at = 0;
  while (at < s.length) {
    if (/^\s*$/.test(s.slice(at))) break;
    re.lastIndex = at;
    const m = re.exec(s);
    if (!m) return null;
    const gap = /^\s/.test(s.slice(at));
    if (m[1]) out.push({ t: 'num', s: m[1], gap });
    else if (m[2]) out.push({ t: 'root', k: m[2] === '√' ? 2 : Number(m[2].slice(4, -1)), gap });
    else if (m[3]) {
      let w = m[3]; let first = true;
      while (w) {
        const fn = FUNCTIONS.find((f) => w.toLowerCase().startsWith(f));
        out.push(fn ? { t: 'fn', s: fn, gap: gap && first } : { t: 'var', s: w[0], gap: gap && first });
        w = w.slice(fn ? fn.length : 1); first = false;
      }
    } else if (!/[°'′]/.test(m[4])) out.push({ t: m[4], gap });
    at = re.lastIndex;
  }
  return out;
}

const num = (s) => ({ t: 'num', s: String(s), v: Number(s) });
// One expression → a tree, or null: { t: 'num' | 'var' | 'sum' | 'product' | 'fraction' | 'power' | 'neg' | 'root' | 'fn', … }
export function parse(text) {
  const list = tokens(tidy(text));
  if (!list?.length) return null;
  let i = 0;
  const is = (t) => list[i]?.t === t;
  const fail = () => { throw new Error('unread'); };
  const sum = () => {
    const parts = [];
    let sign = 1;
    if (is('+')) i += 1; else if (is('-')) { sign = -1; i += 1; }
    for (;;) {
      const p = product();
      parts.push(sign < 0 ? { t: 'neg', a: p } : p);
      if (is('+')) sign = 1; else if (is('-')) sign = -1; else break;
      i += 1;
    }
    return parts.length === 1 ? parts[0] : { t: 'sum', a: parts };
  };
  const signed = () => { if (is('-')) { i += 1; return { t: 'neg', a: signed() }; } if (is('+')) i += 1; return power(); };
  const starts = () => ['num', 'var', 'fn', 'root', '('].includes(list[i]?.t);
  const product = () => {
    let left = signed();
    for (;;) {
      if (is('*')) { i += 1; left = { t: 'product', a: [left, signed()] }; } else if (is('/')) { i += 1; left = { t: 'fraction', a: left, b: bottom() }; } else if (starts()) {
        // "2 1/7" is a mixed number, "2x" and "2(x + 1)" are products. Two numbers side by side are not one answer.
        if (is('num')) {
          if (left.t === 'num' && Number.isInteger(left.v) && list[i].gap && list[i + 1]?.t === '/' && list[i + 2]?.t === 'num') {
            left = { t: 'mixed', a: left, b: { t: 'fraction', a: num(list[i].s), b: num(list[i + 2].s) } }; i += 3; continue;
          }
          fail();
        }
        left = { t: 'product', a: [left, power()] };
      } else return left;
    }
  };
  // "19x/30x" is read as (19x)/(30x) only with brackets; "1/2x" is read as (1/2)x, as it is printed.
  const bottom = () => signed();
  const power = () => {
    let base = atom();
    while (is('^')) { i += 1; const p = is('-') ? signed() : atom(); base = { t: 'power', a: base, b: p }; }
    if (is('%')) { i += 1; base = { t: 'fraction', a: base, b: num(100) }; }
    return base;
  };
  const atom = () => {
    const k = list[i];
    if (!k) fail();
    i += 1;
    if (k.t === 'num') return num(k.s);
    if (k.t === 'var') return { t: 'var', s: k.s };
    if (k.t === 'root') return { t: 'root', k: k.k, a: atom() };
    if (k.t === 'fn') { const a = is('(') ? atom() : power(); return k.s === 'sqrt' || k.s === 'cbrt' ? { t: 'root', k: k.s === 'sqrt' ? 2 : 3, a } : { t: 'fn', s: k.s, a }; }
    if (k.t === '(') { const a = sum(); if (!is(')')) fail(); i += 1; return a; }
    return fail();
  };
  try {
    const tree = sum();
    return i === list.length ? tree : null;
  } catch { return null; }
}

// ---------- comparing ----------
export function value(n, vars = {}) {
  switch (n.t) {
    case 'num': return n.v;
    case 'var': return n.s === 'π' ? Math.PI : vars[n.s] ?? NaN;
    case 'neg': return -value(n.a, vars);
    case 'sum': return n.a.reduce((t, x) => t + value(x, vars), 0);
    case 'product': return n.a.reduce((t, x) => t * value(x, vars), 1);
    case 'fraction': return value(n.a, vars) / value(n.b, vars);
    case 'mixed': return value(n.a) + value(n.b);
    case 'power': return value(n.a, vars) ** value(n.b, vars);
    case 'root': return n.k === 3 ? Math.cbrt(value(n.a, vars)) : value(n.a, vars) ** (1 / n.k);
    case 'fn': { const x = value(n.a, vars); return n.s === 'log' ? Math.log10(x) : Math[n.s]((x * Math.PI) / 180); }
    default: return NaN;
  }
}
const lettersOf = (n, set = new Set()) => { if (n.t === 'var' && n.s !== 'π') set.add(n.s); for (const c of [n.a, n.b].flat()) if (c?.t) lettersOf(c, set); return set; };
const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
// Equal for every value of the letters (tried at a few unusual values).
export function equal(a, b, ratio = false) {
  const letters = [...new Set([...lettersOf(a), ...lettersOf(b)])].sort();
  let tried = 0; let k = null;
  for (let n = 0; n < (letters.length ? 10 : 1); n += 1) {
    // From n = 6 the first letters are much larger than the last ones, so that √(P – d) and √(A – w²) have a value.
    const vars = Object.fromEntries(letters.map((l, i) => [l, n < 6 ? 1.37 + n * 0.83 + i * 0.619 + ((n * i) % 3) * 0.271 : (57.3 + n) / 11 ** i + 0.13 * n]));
    const [x, y] = [value(a, vars), value(b, vars)];
    if (!Number.isFinite(x) || !Number.isFinite(y)) { if (Number.isFinite(x) !== Number.isFinite(y)) return false; continue; }
    tried += 1;
    if (ratio) { if (Math.abs(y) < 1e-9 || Math.abs(x) < 1e-9) continue; k ??= x / y; if (!near(x / y, k)) return false; } else if (!near(x, y)) return false;
  }
  return tried > 0;
}
// The way it is written, without the order of terms and factors: 3 + x² and x² + 3 are the same, 6/8 and 3/4 are not.
export function shape(n) {
  const parts = (x) => { // → { sign, top: [], bottom: [] }
    if (x.t === 'neg') { const p = parts(x.a); return { ...p, sign: -p.sign }; }
    if (x.t === 'product') return x.a.map(parts).reduce((p, q) => ({ sign: p.sign * q.sign, top: [...p.top, ...q.top], bottom: [...p.bottom, ...q.bottom] }));
    if (x.t === 'fraction') { const [p, q] = [parts(x.a), parts(x.b)]; return { sign: p.sign * q.sign, top: [...p.top, ...q.bottom], bottom: [...p.bottom, ...q.top] }; }
    return { sign: 1, top: [shape(x)], bottom: [] };
  };
  switch (n.t) {
    case 'num': return String(n.v);
    case 'var': return n.s;
    case 'sum': return `(${n.a.map(shape).sort().join('+')})`;
    case 'mixed': return `[${shape(n.a)}_${shape(n.b)}]`;
    case 'power': return `${shape(n.a)}^${shape(n.b)}`;
    case 'root': return `r${n.k}${shape(n.a)}`;
    case 'fn': return `${n.s}${shape(n.a)}`;
    default: {
      const p = parts(n);
      const [top, bottom] = [p.top, p.bottom].map((l) => l.filter((s) => s !== '1').sort().join('*'));
      return `${p.sign < 0 ? '-' : ''}${top || '1'}${bottom ? `/${bottom}` : ''}`;
    }
  }
}

// "x >= 3", "y = 2x + 1", "(9, -7)", "3, 5", "2x + 1" → { type, parts: [trees], ops }
export function read(text) {
  let s = tidy(text).replace(/\s+/g, ' ');
  if (!s) return null;
  const trees = (list) => { const out = list.map(parse); return out.length && out.every(Boolean) ? out : null; };
  const signs = s.match(/<=|>=|[<>=]/g);
  if (signs) {
    let parts = trees(s.split(/<=|>=|[<>=]/));
    if (!parts) return null;
    if (signs.every((o) => o === '=')) return signs.length === 1 ? { type: 'equation', parts } : null;
    let ops = signs;
    if (ops.some((o) => o === '=')) return null;
    if (ops[0][0] === '>') { parts = [...parts].reverse(); ops = [...ops].reverse().map((o) => o.replace('>', '<')); }
    return ops.every((o) => o[0] === '<') ? { type: 'inequality', parts, ops } : null;
  }
  const pair = s.match(/^\(([^()]*(?:\([^()]*\)[^()]*)*)\)$/);
  if (pair && /[,;]/.test(pair[1])) { const parts = trees(pair[1].split(/[,;]/)); return parts && { type: 'point', parts }; }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, ''); // 26,122
  if (/^-?\d+,\d+$/.test(s) && !/^-?\d+,\d{3}$/.test(s)) return { type: 'list', parts: trees(s.split(',')), comma: Number(s.replace(',', '.')) };
  if (/[,;]|\band\b/.test(s)) { const parts = trees(s.split(/[,;]|\band\b/)); return parts && { type: 'list', parts }; }
  const one = parse(s);
  return one && { type: 'expression', parts: [one] };
}

// A unit or name that the student wrote around the number: "x = 5", "£12", "88 cm²", "40°".
const bare = (text) => tidy(text).replace(/^[a-zA-Z]{1,3}\s*=\s*/, '').replace(/^[$£€]\s*/, '')
  .replace(/(\d|\))\s*(?:°|degrees?|(?:mm|cm|km|m|g|kg|ml|litres?|l|s|min(?:ute)?s?|h|hours?|years?|dollars|cents|marks|people|km\/h|m\/s|g\/cm|g\/m|kg\/m)(?:\^\(?-?\d\)?)?)$/i, '$1').trim();

const sameOps = (a, b) => a.join() === b.join();
function compareTrees(given, want) { // two results of read() → 'same' (written the same way) | 'equal' | null
  if (given.type !== want.type || given.parts.length !== want.parts.length) return null;
  if (given.type === 'inequality' && !sameOps(given.ops, want.ops)) return null;
  if (given.type === 'equation') {
    const side = (r) => ({ t: 'sum', a: [r.parts[0], { t: 'neg', a: r.parts[1] }] });
    if (!equal(side(given), side(want), true)) return null;
    return [0, 1].every((i) => shape(given.parts[i]) === shape(want.parts[i])) ? 'same' : 'equal';
  }
  if (!given.parts.every((p, i) => equal(p, want.parts[i]))) return null;
  return given.parts.every((p, i) => shape(p) === shape(want.parts[i])) ? 'same' : 'equal';
}

const figures = (s) => { const d = s.replace(/^-/, '').replace(/e.*/, ''); return d.includes('.') ? d.replace('.', '').replace(/^0+/, '').length : d.replace(/^0+/, '').length; };
const decimals = (s) => (s.split('.')[1] || '').length;

// One box and what the student wrote → { state, value }
// state: right | empty | unread | form (equal, but maybe not in the form that is asked for) | rounded | sign | power | wrong
export function checkMaths(box, given) {
  let raw = String(given?.value ?? '').trim();
  if (!raw) return { state: 'empty' };
  if (box.kind === 'words') {
    const flat = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\b(a|an|the|it is|its)\b/g, ' ').replace(/\s+/g, ' ').trim();
    return { state: box.accept.some((a) => flat(a.w) === flat(raw)) ? 'right' : 'unread' };
  }
  // "2 x 3": times, when the answer has no letter x.
  if (!box.accept?.some((a) => /x/.test(a.e || ''))) raw = raw.replace(/(\d|\))\s*[xX]\s*(?=[\d(])/g, '$1*');
  if (box.roots) { // several values in any order: "x = 1.5 or x = -2"
    const got = raw.replace(/[a-zA-Zθ]\s*=\s*/g, '').split(/[,;]|\b(?:and|or)\b/).map((t) => t.trim()).filter(Boolean);
    if (!got.length) return { state: 'unread' };
    const states = got.map((v) => box.roots.map((accept) => checkMaths({ ...box, roots: undefined, accept }, { value: v }).state));
    if (states.some((l) => l.includes('unread'))) return { state: 'unread' };
    if (got.length !== box.roots.length) return { state: 'wrong' };
    const each = (state) => box.roots.every((_, i) => states.some((l) => l[i] === 'right' || l[i] === state));
    return { state: each('right') ? 'right' : each('rounded') ? 'rounded' : 'wrong' };
  }
  if (box.kind === 'number') {
    const text = bare(raw).replace(/%$/, box.unit === '%' ? '' : '%');
    const got = read(text);
    const v = got?.comma ?? (got?.type === 'expression' && !lettersOf(got.parts[0]).size ? value(got.parts[0]) : null);
    if (v === null || !Number.isFinite(v)) return { state: 'unread' };
    const plain = /^-?\d*\.?\d+$/.test(text) ? text : null;
    const hit = (x) => box.accept.some((a) => {
      if (a.min !== undefined) return x >= a.min - 1e-9 && x <= a.max + 1e-9;
      const key = parse(a.v); const exact = value(key);
      if (near(x, exact)) return true;
      // The decimal of a fraction, to at least 3 significant figures: 0.152 for 5/33.
      if (!plain || key.t === 'num' || (key.t === 'neg' && key.a.t === 'num') || box.form || figures(plain) < 3) return false;
      return Math.abs(x - exact) <= 0.5 * 10 ** -decimals(plain) * (1 + 1e-6);
    });
    if (hit(v)) return { state: 'right', value: v };
    if (v && hit(-v)) return { state: 'sign', value: v };
    // Right, but rounded to fewer figures than 3.
    if (plain && figures(plain) < 3 && box.accept.some((a) => {
      const exact = a.min !== undefined ? (a.min + a.max) / 2 : value(parse(a.v));
      return Math.abs(exact - v) <= 0.5 * 10 ** -decimals(plain) * (1 + 1e-6) && !Number.isInteger(exact);
    })) return { state: 'rounded', value: v };
    if (v) for (let k = 1; k <= 6; k += 1) if (hit(v * 10 ** k) || hit(v / 10 ** k)) return { state: 'power', value: v };
    return { state: 'wrong', value: v };
  }
  let result = null;
  for (const a of box.accept) {
    const want = read(a.e);
    if (!want) continue;
    let got = read(raw);
    // "y = 2x + 1" where the box already says "y =", and the other way round.
    if (got?.type === 'equation' && want.type !== 'equation' && got.parts[0].t === 'var') got = { type: 'expression', parts: [got.parts[1]] };
    if (got?.type !== want.type) got = read(want.type === 'expression' ? bare(raw) : want.type === 'point' ? `(${raw.replace(/^\(|\)$/g, '')})` : raw);
    if (!got || got.type !== want.type) { result ??= 'unread'; continue; }
    const same = compareTrees(got, want);
    if (same === 'same' || (same && !box.form)) return { state: 'right' };
    if (same) result = 'form';
    else if (want.type === 'list' && got.parts.length === want.parts.length && want.parts.every((w) => got.parts.some((g) => equal(g, w)))) result = 'form'; // another order
    else if (result !== 'form') result = 'wrong';
  }
  return { state: result || 'unread' };
}

// ---------- showing ----------
const html = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inside = (n) => (n.t === 'sum' || n.t === 'neg' ? `<mrow><mo>(</mo>${markup(n)}<mo>)</mo></mrow>` : `<mrow>${markup(n)}</mrow>`);
function markup(n) {
  switch (n.t) {
    case 'num': return `<mn>${n.s}</mn>`;
    case 'var': return `<mi>${html(n.s)}</mi>`;
    case 'neg': return `<mo>−</mo>${n.a.t === 'sum' ? inside(n.a) : markup(n.a)}`;
    case 'sum': return n.a.map((x, i) => (x.t === 'neg' ? `<mo>−</mo>${x.a.t === 'sum' ? inside(x.a) : markup(x.a)}` : `${i ? '<mo>+</mo>' : ''}${markup(x)}`)).join('');
    case 'product': { const [a, b] = n.a; const times = /^(num|mixed|neg)$/.test(b.t) || (b.t === 'power' && b.a.t === 'num') || (b.t === 'fraction' && a.t !== 'num'); return `${inside(a)}${times ? '<mo>×</mo>' : ''}${inside(b)}`; }
    case 'fraction': return `<mfrac><mrow>${markup(n.a)}</mrow><mrow>${markup(n.b)}</mrow></mfrac>`;
    case 'mixed': return markup(n.a) + markup(n.b);
    case 'power': return `<msup>${/^(num|var)$/.test(n.a.t) ? markup(n.a) : `<mrow><mo>(</mo>${markup(n.a)}<mo>)</mo></mrow>`}<mrow>${markup(n.b)}</mrow></msup>`;
    case 'root': return n.k === 2 ? `<msqrt>${markup(n.a)}</msqrt>` : `<mroot><mrow>${markup(n.a)}</mrow><mn>${n.k}</mn></mroot>`;
    case 'fn': return `<mi>${n.s}</mi>${inside(n.a)}`;
    default: return '';
  }
}
// What the student typed, as printed maths (MathML), or null when it cannot be read. Only tags made here are in it.
export function mathml(text) {
  const r = read(text);
  if (!r) return null;
  const parts = r.parts.map((p) => `<mrow>${markup(p)}</mrow>`);
  const sign = { '<=': '⩽', '>=': '⩾', '<': '&lt;', '>': '&gt;' };
  const body = r.type === 'inequality' ? parts.map((p, i) => p + (r.ops[i] ? `<mo>${sign[r.ops[i]]}</mo>` : '')).join('')
    : r.type === 'equation' ? parts.join('<mo>=</mo>')
      : r.type === 'point' ? `<mo>(</mo>${parts.join('<mo>,</mo>')}<mo>)</mo>` : parts.join('<mo>,</mo><mspace width="0.4em"/>');
  return `<math>${body}</math>`;
}
