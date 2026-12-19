// Response security headers, applied to every response by src/proxy.ts.
// Kept free of Next.js imports so it can be unit-tested directly.

/**
 * Content-Security-Policy for the dashboard. Event fields shown here are written by
 * attackers, so script execution is limited to same-origin files plus scripts that
 * carry this request's nonce ('strict-dynamic' lets those load Next's chunks).
 *
 * style-src keeps 'unsafe-inline': React `style={...}` attributes, Recharts, sonner and
 * the chart theme <style> cannot carry a nonce, and a nonce would disable
 * 'unsafe-inline' for attributes. Log content is only ever rendered as text, so no
 * attacker-controlled style can reach the page.
 */
export function buildCsp(nonce: string, dev = false) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ")
}

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
}
