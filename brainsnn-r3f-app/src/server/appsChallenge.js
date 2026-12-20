/**
 * Domain verification for submitting XIO Connect as a ChatGPT app.
 *
 * OpenAI checks that whoever submits an app controls the MCP server's domain
 * by fetching a token it issued, as plain text, from
 * /.well-known/openai-apps-challenge at the root of that host. The token is
 * set in OPENAI_APPS_CHALLENGE_TOKEN (docs/xio-connect-directory.md). Without
 * it, or with a value that is not one printable word, the path is a 404, as it
 * was before this route existed.
 */
const TOKEN = /^[\x21-\x7e]{1,512}$/;

/** @param {{ env?: Record<string, string | undefined> }} [options] */
export function createAppsChallenge({ env = process.env } = {}) {
  const value = String(env.OPENAI_APPS_CHALLENGE_TOKEN || '').trim();
  const token = TOKEN.test(value) ? value : '';
  /** @param {any} _req @param {any} res */
  return (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.type('text/plain');
    if (!token) return res.status(404).send('Not found.');
    return res.send(token);
  };
}
