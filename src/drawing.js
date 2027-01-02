import { query } from './db.js';

// An answer can hold a drawing made on the website's drawing board. In the answer text it stands after the words, as
// "[drawing]{…}": the lines themselves, a few KB, which the website draws again for the student and the teacher. For the AI
// the website also sends a picture of the finished drawing on its paper. That picture is kept only until the answer is marked.
const SIGN = '[drawing]{';
const MAX = { words: 20_000, lines: 60_000, picture: 180_000 };

export const hasDrawing = (answer) => String(answer || '').includes(SIGN);
export const wordsOf = (answer) => String(answer || '').split(SIGN)[0].trim();

// The answer of a request, with both parts at a sensible size. A drawing that is cut or damaged is left out.
export function answerOf(body) {
  const text = String(body?.answer || '');
  const at = text.indexOf(SIGN);
  if (at < 0) return text.slice(0, MAX.words);
  const words = text.slice(0, Math.min(at, MAX.words));
  const lines = text.slice(at + SIGN.length - 1);
  try {
    if (lines.length <= MAX.lines && Array.isArray(JSON.parse(lines).s)) return `${words}[drawing]${lines}`;
  } catch { /* not a drawing */ }
  return words;
}

// { media, data (base64) } or null. Only a real JPEG or PNG is taken.
function check(base64) {
  if (typeof base64 !== 'string' || base64.length > MAX.picture * 1.4) return null;
  const image = Buffer.from(base64, 'base64');
  const media = image.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg' : image.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'image/png' : null;
  return media && image.length <= MAX.picture ? { media, data: image.toString('base64') } : null;
}
export const pictureOf = (body, answer) => (hasDrawing(answer) ? check(body?.picture) : null);

// Pictures waiting for the AI. The key says for which answer.
export const attemptKey = (id) => `attempt ${id}`;
export const mockKey = (assignmentId, studentId, questionId) => `mock ${assignmentId} ${studentId} ${questionId}`;
export async function keepPicture(key, userId, picture) {
  if (!picture) return dropPicture(key);
  return query(
    `INSERT INTO drawing_pictures (key, user_id, image) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET image = EXCLUDED.image, created_at = now()`,
    [key, userId, Buffer.from(picture.data, 'base64')],
  );
}
export async function keptPicture(key) {
  const { rows: [row] } = await query('SELECT image FROM drawing_pictures WHERE key = $1', [key]);
  return row ? check(row.image.toString('base64')) : null;
}
export const dropPicture = (key) => query('DELETE FROM drawing_pictures WHERE key = $1', [key]);
