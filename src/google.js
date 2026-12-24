import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

// "Sign in with Google": the browser gets a signed ID token from Google, and this checks that Google really
// signed it, for this site, and that it has not expired. No password or secret from Google is stored.
// Set GOOGLE_CLIENT_ID (from Google Cloud Console) to turn it on.
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const googleClientId = () => (process.env.GOOGLE_CLIENT_ID || '').trim() || null;

let keys = { at: 0, list: [] };
async function keyFor(kid) {
  const find = () => keys.list.find((k) => k.kid === kid);
  // Google changes its keys now and then: reload hourly, or when a new one appears (at most once a minute).
  if (Date.now() - keys.at > 3600_000 || (!find() && Date.now() - keys.at > 60_000)) {
    const res = await fetch(CERTS_URL, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Google keys: HTTP ${res.status}`);
    keys = { at: Date.now(), list: (await res.json()).keys };
  }
  return find();
}

// Returns the Google account's permanent id, or null when the token is not a valid one for this site.
export async function verifyGoogleToken(token) {
  const clientId = googleClientId();
  const kid = jwt.decode(String(token || ''), { complete: true })?.header?.kid;
  if (!clientId || !kid) return null;
  const jwk = await keyFor(kid);
  if (!jwk) return null;
  try {
    const data = jwt.verify(String(token), crypto.createPublicKey({ key: jwk, format: 'jwk' }), {
      algorithms: ['RS256'], audience: clientId, issuer: ['accounts.google.com', 'https://accounts.google.com'],
    });
    return data.sub && data.exp ? String(data.sub) : null;
  } catch {
    return null;
  }
}
