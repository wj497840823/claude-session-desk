export const MAX_CLAUDE_ENV_ENTRIES = 50
export const MAX_CLAUDE_ENV_KEY = 100
export const MAX_CLAUDE_ENV_VALUE = 2000

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Keeps valid KEY=value pairs; drops malformed keys, non-strings and oversized values. */
export function normalizeClaudeEnv(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result: Record<string, string> = {}
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_CLAUDE_ENV_ENTRIES) break
    const key = rawKey.trim()
    if (!KEY_RE.test(key) || key.length > MAX_CLAUDE_ENV_KEY) continue
    if (
      typeof rawValue !== 'string' ||
      rawValue.length > MAX_CLAUDE_ENV_VALUE ||
      rawValue.includes('\u0000')
    ) {
      continue
    }
    result[key] = rawValue
    count += 1
  }
  return result
}

/** Parses one `KEY=VALUE` per line; blank lines and `#` comments are ignored. */
export function parseClaudeEnvText(text: string): Record<string, string> {
  const raw: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const index = trimmed.indexOf('=')
    if (index <= 0) continue
    const key = trimmed.slice(0, index).trim()
    if (!KEY_RE.test(key)) continue
    raw[key] = trimmed.slice(index + 1)
  }
  return normalizeClaudeEnv(raw)
}

export function formatClaudeEnvText(env: Record<string, string>): string {
  return Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n')
}