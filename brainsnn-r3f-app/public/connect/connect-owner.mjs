// Owner sign-in for the XIO Connect pages. It is the site's existing World
// passcode session (the one the Workspace uses), kept in this tab only: the
// token sits in sessionStorage and ends when the tab closes or after 12 hours.

const KEY = 'xio.connect.owner.v1';

export class OwnerRequired extends Error {}

/** A session token, if this tab is signed in. */
export function ownerToken({ storage = globalThis.sessionStorage, now = Date.now() } = {}) {
  try {
    const value = JSON.parse(storage?.getItem(KEY) || 'null');
    if (value && typeof value.token === 'string' && value.expiresAt > now) return value.token;
  } catch { /* storage can be blocked; then nobody is signed in */ }
  return null;
}

export function signOut({ storage = globalThis.sessionStorage } = {}) {
  try { storage?.removeItem(KEY); } catch { /* nothing to clear */ }
}

/** @param {string} passcode */
export async function signIn(passcode, { storage = globalThis.sessionStorage, fetch = globalThis.fetch } = {}) {
  const response = await fetch('/api/world/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.kind !== 'owner' || typeof data.token !== 'string') {
    throw new Error(data.detail || 'That passcode did not sign you in as the site owner.');
  }
  try {
    storage?.setItem(KEY, JSON.stringify({ token: data.token, expiresAt: Date.now() + Math.max(60, Number(data.expiresInSeconds) || 3600) * 1000 - 60000 }));
  } catch { /* the session still works for this page */ }
  return data.token;
}

/**
 * Call the owner API under /api/xio-connect. Throws OwnerRequired when the
 * session is missing or expired, and an Error with `problems` when a record
 * does not validate.
 * @param {string} method @param {string} path @param {unknown} [body]
 */
export async function ownerApi(method, path, body, { token = ownerToken(), fetch = globalThis.fetch } = {}) {
  if (!token) throw new OwnerRequired('Sign in as the site owner first.');
  const response = await fetch(`/api/xio-connect${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    signOut();
    throw new OwnerRequired(data.error || 'Your owner session ended. Sign in again.');
  }
  if (!response.ok) {
    const error = new Error(data.error || `The request failed (${response.status}).`);
    error.problems = Array.isArray(data.problems) ? data.problems : [];
    throw error;
  }
  return data;
}
