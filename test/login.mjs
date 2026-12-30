import crypto from 'node:crypto';

// A login for a test account, straight into the LOCAL test database: the tests' way past the login page.
export async function loginAs(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.query('INSERT INTO user_sessions (user_id, token_hash, token_version) SELECT id, $2, token_version FROM users WHERE id = $1',
    [userId, crypto.createHash('sha256').update(token).digest('hex')]);
  return token;
}
