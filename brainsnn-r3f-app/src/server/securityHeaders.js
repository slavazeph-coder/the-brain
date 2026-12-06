/**
 * Response headers every BrainSNN response carries (docs/enterprise-readiness.md, "Transport and browser").
 *
 * - HSTS on HTTPS requests only (Railway terminates TLS and sets X-Forwarded-Proto). No includeSubDomains or preload:
 *   those bind every subdomain for a year and are an owner decision.
 * - Framing: same origin only. The Workspace embeds its tools from this origin; nothing else may frame the site, with
 *   one exception: the robot game (/world/game.html) may be framed by Hugging Face, whose Space shows it
 *   (docs/huggingface.md). That page drops X-Frame-Options, which cannot name another site, and lists the framers
 *   in frame-ancestors. Every other path, including the game's own scripts and links, keeps the same-origin rule.
 * - nosniff, a strict referrer policy and no Flash/PDF plugin policies.
 * - Permissions-Policy denies powerful features no BrainSNN page uses. Camera, microphone, location and motion stay at
 *   the browser default (this origin and its same-origin frames), because Walk and the capture tools use them.
 *
 * A full script Content-Security-Policy is not set: the pages rely on inline module bootstraps, blob workers and
 * WebAssembly, and a policy that breaks capture on one browser is worse than none. CSP here covers framing and
 * base/object only, which cannot break rendering.
 */

export const PERMISSIONS_POLICY = [
  // Only features Chrome recognises: an unknown one (e.g. bluetooth) logs a console warning on every page.
  'payment=()', 'usb=()', 'serial=()', 'hid=()', 'midi=()', 'display-capture=()',
  'browsing-topics=()', 'interest-cohort=()',
].join(', ');

export const CONTENT_SECURITY_POLICY = "frame-ancestors 'self'; base-uri 'self'; object-src 'none'";

/** Pages another site may frame, and the origins allowed to frame them. Exact paths only: anything else is same-origin. */
export const FRAMEABLE_PAGES = Object.freeze({
  // The Hugging Face Space page (huggingface.co) frames its static app (*.hf.space), which frames the game.
  '/world/game.html': Object.freeze(['https://huggingface.co', 'https://*.hf.space']),
});

export function contentSecurityPolicyFor(path) {
  const framers = Object.hasOwn(FRAMEABLE_PAGES, path) ? FRAMEABLE_PAGES[path] : null;
  return framers ? CONTENT_SECURITY_POLICY.replace("frame-ancestors 'self'", `frame-ancestors 'self' ${framers.join(' ')}`) : CONTENT_SECURITY_POLICY;
}

export const HSTS = 'max-age=31536000';

function isHttps(req) {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return forwarded === 'https' || Boolean(req.socket?.encrypted);
}

export function securityHeaders() {
  return function applySecurityHeaders(req, res, next) {
    const policy = contentSecurityPolicyFor(req.path);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // X-Frame-Options can only say SAMEORIGIN or DENY; a page other sites may frame relies on frame-ancestors alone.
    if (policy === CONTENT_SECURITY_POLICY) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
    // Responses that pass their own policy to writeHead (sandboxed source downloads) replace this one.
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (isHttps(req)) res.setHeader('Strict-Transport-Security', HSTS);
    next();
  };
}

/** RFC 9116 security.txt. Expires is a year from `now`; the file is generated per request so it never goes stale. */
export function securityTxt(now = new Date(), origin = 'https://www.brainsnn.com') {
  const expires = new Date(now.getTime() + 365 * 86400000);
  expires.setUTCHours(0, 0, 0, 0);
  return [
    'Contact: mailto:hello@brainsnn.com',
    `Expires: ${expires.toISOString()}`,
    'Preferred-Languages: en',
    `Canonical: ${origin}/.well-known/security.txt`,
    `Policy: ${origin}/trust#report`,
    '',
  ].join('\n');
}
