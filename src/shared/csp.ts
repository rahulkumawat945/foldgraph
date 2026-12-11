export type CspMode = 'development' | 'production'

const BASE_POLICY = [
  "default-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'"
]

/**
 * Production stays on `'self'`: no remote scripts, fonts, images, or requests.
 * Development adds the inline React-refresh bootstrap that Vite injects and
 * the local HMR socket. Everything else is identical so a production-only
 * regression cannot hide behind a looser dev policy.
 */
export function buildContentSecurityPolicy(mode: CspMode): string {
  if (mode === 'production') {
    return [...BASE_POLICY, "style-src 'self' 'unsafe-inline'", "script-src 'self'", "connect-src 'self'"].join('; ')
  }

  return [
    ...BASE_POLICY,
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'",
    "connect-src 'self' ws://localhost:*"
  ].join('; ')
}
