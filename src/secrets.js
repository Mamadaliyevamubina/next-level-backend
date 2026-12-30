import crypto from 'node:crypto';

// Keys and tokens are only ever kept in the database encrypted, with a key made from JWT_SECRET. `purpose` keeps the
// different kinds apart. A new JWT_SECRET means that they must be entered again.
const keyFor = (purpose) => {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set');
  return crypto.createHash('sha256').update(`${purpose}:${process.env.JWT_SECRET}`).digest();
};

export function encrypt(purpose, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyFor(purpose), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}

export function decrypt(purpose, stored) {
  const b = Buffer.from(stored, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', keyFor(purpose), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
