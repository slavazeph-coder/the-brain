import { describe, expect, it } from '../test/tinyVitest.js';
import { createAppsChallenge } from './appsChallenge.js';

function call(handler) {
  const res = { status: 200, headers: {}, body: '' };
  const api = {
    setHeader: (name, value) => { res.headers[name.toLowerCase()] = value; return api; },
    type: (value) => { res.headers['content-type'] = value; return api; },
    status: (code) => { res.status = code; return api; },
    send: (body) => { res.body = body; return api; },
  };
  handler({}, api);
  return res;
}

describe('ChatGPT app domain verification', () => {
  it('serves the configured token as plain text, uncached', () => {
    const res = call(createAppsChallenge({ env: { OPENAI_APPS_CHALLENGE_TOKEN: '  abc123-XYZ_token  ' } }));
    expect(res.status).toBe(200);
    expect(res.body).toBe('abc123-XYZ_token');
    expect(res.headers['content-type']).toBe('text/plain');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('is a 404 when no token is set, or the value is not one printable word', () => {
    for (const value of [undefined, '', '   ', 'two words', 'line\nbreak', 'x'.repeat(513)]) {
      const res = call(createAppsChallenge({ env: { OPENAI_APPS_CHALLENGE_TOKEN: value } }));
      expect(res.status).toBe(404);
      expect(res.body).toBe('Not found.');
    }
  });
});
