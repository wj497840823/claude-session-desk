import { describe, expect, it } from 'vitest'
import {
  formatClaudeEnvText,
  normalizeClaudeEnv,
  parseClaudeEnvText
} from '../src/shared/env'

describe('claude launch environment', () => {
  it('keeps valid keys and drops invalid entries', () => {
    expect(normalizeClaudeEnv({
      CLAUDE_CODE_AUTO_MODE_SERVER: '0',
      'bad key': 'x',
      '1BAD': 'x',
      OK_VALUE: 42,
      PATH: 'C:\\tools'
    })).toEqual({
      CLAUDE_CODE_AUTO_MODE_SERVER: '0',
      PATH: 'C:\\tools'
    })
  })

  it('parses KEY=VALUE lines and ignores comments and invalid lines', () => {
    expect(parseClaudeEnvText([
      'CLAUDE_CODE_AUTO_MODE_SERVER=0',
      '# comment',
      '',
      'BAD KEY=x',
      'CLAUDE_CODE_AUTO_MODE_MODEL=claude-sonnet-4-6',
      'EQ=a=b'
    ].join('\n'))).toEqual({
      CLAUDE_CODE_AUTO_MODE_SERVER: '0',
      CLAUDE_CODE_AUTO_MODE_MODEL: 'claude-sonnet-4-6',
      EQ: 'a=b'
    })
  })

  it('formats entries back to lines', () => {
    expect(formatClaudeEnvText({ A: '1', B: '2' })).toBe('A=1\nB=2')
    expect(formatClaudeEnvText({})).toBe('')
  })

  it('caps the number of entries', () => {
    const env: Record<string, string> = {}
    for (let index = 0; index < 60; index += 1) env[`K${index}`] = 'v'
    expect(Object.keys(normalizeClaudeEnv(env))).toHaveLength(50)
  })
})