# Git 变更面板实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Claude Session Desk 中提供按项目查看 Git 工作区状态、diff 预览、暂存/取消暂存和提交的能力。

**Architecture:** 主进程新增 `GitService`，通过 `execFile` 调用系统 Git，解析 porcelain v2 输出并经 IPC 暴露；渲染层用 zustand 缓存在项目栏显示徽章，并用右侧抽屉面板展示分组文件、diff 和提交区。所有写操作经主进程串行化并做路径白名单校验。

**Tech Stack:** Electron 45、React 19、TypeScript、zustand、Vitest、系统 Git CLI。

**执行约定：** 当前工作区已有 1.2.0 的未提交改动。除非用户明确要求，**不要执行 `git commit`**，每个任务结束时只运行检查命令。

---

## 文件结构

新增：

- `src/main/gitPorcelain.ts`：解析 `status --porcelain=v2 -z` 与 `diff --numstat -z`。
- `src/main/gitGroup.ts`：把解析结果转换为 `GitStatus` 与计数。
- `src/main/git.ts`：`GitService`，执行 Git、缓存、并发控制、路径白名单、写操作。
- `src/renderer/src/lib/git.ts`：批量刷新、项目键筛选、错误文案。
- `src/renderer/src/components/GitPanel.tsx`：右侧 Git 面板。
- `tests/gitPorcelain.test.ts`、`tests/gitGroup.test.ts`、`tests/gitService.test.ts`、`tests/rendererGit.test.ts`。

修改：

- `src/shared/types.ts`、`src/shared/ipc.ts`
- `src/preload/index.ts`
- `src/main/ipc.ts`、`src/main/index.ts`
- `src/renderer/src/store.ts`
- `src/renderer/src/components/ProjectRail.tsx`
- `src/renderer/src/App.tsx`
- `src/renderer/src/styles/app.css`

---

## Task 1: 共享类型与 IPC 通道

**Files:**
- Modify: `src/shared/types.ts`
- Modify: `src/shared/ipc.ts`

- [ ] **Step 1: 在 `src/shared/types.ts` 的 `ClaudeViewApi` 之前加入 Git 类型**

```ts
export type GitChangeKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'typechange'

export type GitDiffGroup = 'staged' | 'unstaged' | 'untracked' | 'conflict'

export interface GitFileEntry {
  path: string
  origPath?: string
  indexKind: GitChangeKind | null
  worktreeKind: GitChangeKind | null
  untracked?: boolean
  conflict?: boolean
  stagedAdditions?: number
  stagedDeletions?: number
  worktreeAdditions?: number
  worktreeDeletions?: number
  binary?: boolean
}

export interface GitStatus {
  projectKey: string
  isRepo: boolean
  repoRoot?: string
  branch: string | null
  oid: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  files: GitFileEntry[]
  counts: {
    files: number
    staged: number
    unstaged: number
    untracked: number
    unmerged: number
    modified: number
    added: number
    deleted: number
    renamed: number
  }
  truncated: boolean
  error?: {
    code: 'not-a-repo' | 'git-missing' | 'timeout' | 'failed'
    message: string
  }
  scannedAt: number
}

export interface GitDiff {
  path: string
  diff: string
  binary: boolean
  truncated: boolean
  additions: number
  deletions: number
}

export interface GitCommitResult extends ActionResult {
  commit?: string
}
```

- [ ] **Step 2: 在 `ClaudeViewApi` 接口末尾（`updateSettings` 之前）加入方法**

```ts
  getGitStatus(projectKey: string, force?: boolean): Promise<GitStatus>
  getGitStatuses(projectKeys: string[]): Promise<GitStatus[]>
  getGitDiff(projectKey: string, path: string, group: GitDiffGroup): Promise<GitDiff>
  gitFileAction(projectKey: string, path: string, action: 'open' | 'reveal'): Promise<ActionResult>
  stageGitFile(projectKey: string, path: string): Promise<ActionResult>
  unstageGitFile(projectKey: string, path: string): Promise<ActionResult>
  stageAllGit(projectKey: string): Promise<ActionResult>
  unstageAllGit(projectKey: string): Promise<ActionResult>
  commitGit(projectKey: string, message: string, skipHooks: boolean): Promise<GitCommitResult>
```

- [ ] **Step 3: 在 `src/shared/ipc.ts` 的 `settingsUpdate` 之前加入通道**

```ts
  gitStatus: 'git:status',
  gitStatusBatch: 'git:status-batch',
  gitDiff: 'git:diff',
  gitFileAction: 'git:file-action',
  gitStageFile: 'git:stage-file',
  gitUnstageFile: 'git:unstage-file',
  gitStageAll: 'git:stage-all',
  gitUnstageAll: 'git:unstage-all',
  gitCommit: 'git:commit',
```

- [ ] **Step 4: 类型检查**

Run: `npm run typecheck`
Expected: 通过（此时代码尚未引用新方法）。

---

## Task 2: porcelain v2 解析器

**Files:**
- Create: `tests/gitPorcelain.test.ts`
- Create: `src/main/gitPorcelain.ts`

- [ ] **Step 1: 写失败测试**

创建 `tests/gitPorcelain.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { parseNumstatZ, parsePorcelainV2 } from '../src/main/gitPorcelain'

function statusRecord(record: string): string {
  return `${record}\0`
}

describe('parsePorcelainV2', () => {
  it('parses branch headers and ordinary entries', () => {
    const input = [
      '# branch.oid 5b32cfc9b3bc2bc783654a8fc8e2d34f2dea153c',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa src/main/ipc.ts',
      '? docs/new file.md',
      ''
    ].join('\0')
    const status = parsePorcelainV2(input)
    expect(status.branch).toBe('main')
    expect(status.detached).toBe(false)
    expect(status.upstream).toBe('origin/main')
    expect(status.ahead).toBe(2)
    expect(status.behind).toBe(1)
    expect(status.files).toHaveLength(2)
    expect(status.files[0]).toMatchObject({
      path: 'src/main/ipc.ts',
      indexStatus: '.',
      worktreeStatus: 'M',
      untracked: false,
      conflict: false
    })
    expect(status.files[1]).toMatchObject({ path: 'docs/new file.md', untracked: true })
  })

  it('handles detached HEAD and initial commit', () => {
    const status = parsePorcelainV2(
      ['# branch.oid (initial)', '# branch.head (detached)', ''].join('\0')
    )
    expect(status.oid).toBeNull()
    expect(status.branch).toBeNull()
    expect(status.detached).toBe(true)
  })

  it('consumes the original path of a rename', () => {
    const input = statusRecord(
      '2 RM N... 100644 100644 100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb R100 new name.txt'
    ) + 'old name.txt\0' + statusRecord(
      '? after.txt'
    )
    const status = parsePorcelainV2(input)
    expect(status.files).toHaveLength(2)
    expect(status.files[0]).toMatchObject({
      path: 'new name.txt',
      origPath: 'old name.txt',
      indexStatus: 'R',
      worktreeStatus: 'M'
    })
    expect(status.files[1].path).toBe('after.txt')
  })

  it('parses unmerged entries and skips ignored entries', () => {
    const input = statusRecord(
      'u UU N... 100644 100644 100644 100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb cccccccccccccccccccccccccccccccccccccccc conflict dir/file.txt'
    ) + statusRecord('! ignored.log')
    const status = parsePorcelainV2(input)
    expect(status.files).toHaveLength(1)
    expect(status.files[0]).toMatchObject({
      path: 'conflict dir/file.txt',
      conflict: true,
      indexStatus: 'U',
      worktreeStatus: 'U'
    })
  })

  it('truncates when the file limit is exceeded', () => {
    const input = Array.from({ length: 3 }, (_, index) => statusRecord(`? file${index}.txt`)).join('')
    const status = parsePorcelainV2(input, 2)
    expect(status.files).toHaveLength(2)
    expect(status.truncated).toBe(true)
  })
})

describe('parseNumstatZ', () => {
  it('parses ordinary entries', () => {
    const entries = parseNumstatZ('12\t3\tsrc/main/ipc.ts\0-\t-\timage.png\0')
    expect(entries).toEqual([
      { path: 'src/main/ipc.ts', additions: 12, deletions: 3, binary: false },
      { path: 'image.png', additions: undefined, deletions: undefined, binary: true }
    ])
  })

  it('parses rename entries with an empty path field', () => {
    const entries = parseNumstatZ('2\t0\t\0old.txt\0new.txt\0')
    expect(entries).toEqual([
      { path: 'new.txt', origPath: 'old.txt', additions: 2, deletions: 0, binary: false }
    ])
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/gitPorcelain.test.ts`
Expected: FAIL，提示无法找到模块 `../src/main/gitPorcelain`。

- [ ] **Step 3: 实现解析器**

创建 `src/main/gitPorcelain.ts`：

```ts
export interface ParsedGitFile {
  path: string
  origPath?: string
  indexStatus: string
  worktreeStatus: string
  untracked: boolean
  conflict: boolean
}

export interface ParsedGitStatus {
  branch: string | null
  oid: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  files: ParsedGitFile[]
  truncated: boolean
}

export interface NumstatEntry {
  path: string
  origPath?: string
  additions?: number
  deletions?: number
  binary: boolean
}

const MAX_STATUS_FILES = 2000

function numberOrUndefined(value: string): number | undefined {
  return /^\d+$/.test(value) ? Number(value) : undefined
}

export function parsePorcelainV2(
  input: string,
  maxFiles = MAX_STATUS_FILES
): ParsedGitStatus {
  const records = input.split('\0')
  const status: ParsedGitStatus = {
    branch: null,
    oid: null,
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [],
    truncated: false
  }

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (!record) continue

    if (record.startsWith('# ')) {
      const space = record.indexOf(' ', 2)
      const key = space === -1 ? record.slice(2) : record.slice(2, space)
      const value = space === -1 ? '' : record.slice(space + 1)
      if (key === 'branch.oid') {
        status.oid = value === '(initial)' ? null : value
      } else if (key === 'branch.head') {
        status.detached = value === '(detached)'
        status.branch = status.detached ? null : value
      } else if (key === 'branch.upstream') {
        status.upstream = value
      } else if (key === 'branch.ab') {
        const match = /^\+(\d+)\s+-(\d+)$/.exec(value)
        if (match) {
          status.ahead = Number(match[1])
          status.behind = Number(match[2])
        }
      }
      continue
    }

    if (status.files.length >= maxFiles) {
      status.truncated = true
      break
    }

    const type = record[0]
    if (type === '1') {
      const parts = record.split(' ')
      const xy = parts[1] ?? '..'
      status.files.push({
        path: parts.slice(8).join(' '),
        indexStatus: xy[0] ?? '.',
        worktreeStatus: xy[1] ?? '.',
        untracked: false,
        conflict: false
      })
    } else if (type === '2') {
      const parts = record.split(' ')
      const xy = parts[1] ?? '..'
      const path = parts.slice(9).join(' ')
      const origPath = records[index + 1] ?? ''
      index += 1
      status.files.push({
        path,
        origPath,
        indexStatus: xy[0] ?? '.',
        worktreeStatus: xy[1] ?? '.',
        untracked: false,
        conflict: false
      })
    } else if (type === 'u') {
      const parts = record.split(' ')
      const xy = parts[1] ?? 'UU'
      status.files.push({
        path: parts.slice(10).join(' '),
        indexStatus: xy[0] ?? 'U',
        worktreeStatus: xy[1] ?? 'U',
        untracked: false,
        conflict: true
      })
    } else if (type === '?') {
      status.files.push({
        path: record.slice(2),
        indexStatus: '?',
        worktreeStatus: '?',
        untracked: true,
        conflict: false
      })
    }
  }

  return status
}

export function parseNumstatZ(input: string): NumstatEntry[] {
  const records = input.split('\0')
  const entries: NumstatEntry[] = []

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (!record) continue
    const first = record.indexOf('\t')
    const second = record.indexOf('\t', first + 1)
    if (first < 0 || second < 0) continue

    const additions = record.slice(0, first)
    const deletions = record.slice(first + 1, second)
    const path = record.slice(second + 1)
    const binary = additions === '-' || deletions === '-'

    if (!path) {
      const origPath = records[index + 1] ?? ''
      const nextPath = records[index + 2] ?? ''
      index += 2
      entries.push({
        path: nextPath,
        origPath,
        additions: numberOrUndefined(additions),
        deletions: numberOrUndefined(deletions),
        binary
      })
    } else {
      entries.push({
        path,
        additions: numberOrUndefined(additions),
        deletions: numberOrUndefined(deletions),
        binary
      })
    }
  }

  return entries
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/gitPorcelain.test.ts`
Expected: PASS（全部用例通过）。

---

## Task 3: 状态分组与计数

**Files:**
- Create: `tests/gitGroup.test.ts`
- Create: `src/main/gitGroup.ts`

- [ ] **Step 1: 写失败测试**

创建 `tests/gitGroup.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { buildGitStatus } from '../src/main/gitGroup'
import type { ParsedGitStatus } from '../src/main/gitPorcelain'

function parsed(overrides: Partial<ParsedGitStatus> = {}): ParsedGitStatus {
  return {
    branch: 'main',
    oid: 'abc',
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: [],
    truncated: false,
    ...overrides
  }
}

describe('buildGitStatus', () => {
  it('splits staged and unstaged changes on the same file', () => {
    const status = buildGitStatus({
      projectKey: 'p1',
      repoRoot: '/repo',
      parsed: parsed({
        files: [
          {
            path: 'a.txt',
            indexStatus: 'M',
            worktreeStatus: 'M',
            untracked: false,
            conflict: false
          }
        ]
      }),
      stagedStats: [{ path: 'a.txt', additions: 2, deletions: 0, binary: false }],
      worktreeStats: [{ path: 'a.txt', additions: 1, deletions: 1, binary: false }]
    })
    expect(status.files).toEqual([
      {
        path: 'a.txt',
        origPath: undefined,
        indexKind: 'modified',
        worktreeKind: 'modified',
        stagedAdditions: 2,
        stagedDeletions: 0,
        worktreeAdditions: 1,
        worktreeDeletions: 1,
        binary: false
      }
    ])
    expect(status.counts).toMatchObject({
      files: 1,
      staged: 1,
      unstaged: 1,
      untracked: 0,
      unmerged: 0,
      modified: 1
    })
  })

  it('keeps untracked and conflict entries separate from staged counts', () => {
    const status = buildGitStatus({
      projectKey: 'p1',
      repoRoot: '/repo',
      parsed: parsed({
        files: [
          {
            path: 'new.txt',
            indexStatus: '?',
            worktreeStatus: '?',
            untracked: true,
            conflict: false
          },
          {
            path: 'conflict.txt',
            indexStatus: 'U',
            worktreeStatus: 'U',
            untracked: false,
            conflict: true
          }
        ]
      }),
      stagedStats: [],
      worktreeStats: []
    })
    expect(status.counts).toMatchObject({
      files: 2,
      staged: 0,
      unstaged: 0,
      untracked: 1,
      unmerged: 1
    })
    expect(status.files[0].untracked).toBe(true)
    expect(status.files[1].conflict).toBe(true)
  })

  it('counts renames and deletions once per path', () => {
    const status = buildGitStatus({
      projectKey: 'p1',
      repoRoot: '/repo',
      parsed: parsed({
        files: [
          {
            path: 'new.txt',
            origPath: 'old.txt',
            indexStatus: 'R',
            worktreeStatus: '.',
            untracked: false,
            conflict: false
          },
          {
            path: 'gone.txt',
            indexStatus: 'D',
            worktreeStatus: '.',
            untracked: false,
            conflict: false
          }
        ]
      }),
      stagedStats: [{ path: 'new.txt', additions: 2, deletions: 2, binary: false }],
      worktreeStats: []
    })
    expect(status.counts.files).toBe(2)
    expect(status.counts.renamed).toBe(1)
    expect(status.counts.deleted).toBe(1)
    expect(status.counts.staged).toBe(2)
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/gitGroup.test.ts`
Expected: FAIL，提示无法找到模块 `../src/main/gitGroup`。

- [ ] **Step 3: 实现分组**

创建 `src/main/gitGroup.ts`：

```ts
import type { GitChangeKind, GitFileEntry, GitStatus } from '@shared/types'
import type { NumstatEntry, ParsedGitStatus } from './gitPorcelain'

export interface BuildGitStatusInput {
  projectKey: string
  repoRoot: string
  parsed: ParsedGitStatus
  stagedStats: NumstatEntry[]
  worktreeStats: NumstatEntry[]
}

function kindOf(status: string): GitChangeKind | null {
  switch (status) {
    case 'M':
      return 'modified'
    case 'A':
      return 'added'
    case 'D':
      return 'deleted'
    case 'R':
      return 'renamed'
    case 'C':
      return 'copied'
    case 'T':
      return 'typechange'
    default:
      return null
  }
}

function statMap(entries: NumstatEntry[]): Map<string, NumstatEntry> {
  return new Map(entries.map((entry) => [entry.path, entry]))
}

export function buildGitStatus(input: BuildGitStatusInput): GitStatus {
  const stagedStats = statMap(input.stagedStats)
  const worktreeStats = statMap(input.worktreeStats)

  const files: GitFileEntry[] = input.parsed.files.map((file) => {
    if (file.untracked) {
      return {
        path: file.path,
        indexKind: null,
        worktreeKind: null,
        untracked: true
      }
    }
    if (file.conflict) {
      return {
        path: file.path,
        indexKind: null,
        worktreeKind: null,
        conflict: true
      }
    }
    const staged = stagedStats.get(file.path)
    const worktree = worktreeStats.get(file.path)
    return {
      path: file.path,
      origPath: file.origPath,
      indexKind: kindOf(file.indexStatus),
      worktreeKind: kindOf(file.worktreeStatus),
      stagedAdditions: staged?.additions,
      stagedDeletions: staged?.deletions,
      worktreeAdditions: worktree?.additions,
      worktreeDeletions: worktree?.deletions,
      binary: Boolean(staged?.binary || worktree?.binary)
    }
  })

  const kinds = new Map<GitChangeKind, Set<string>>()
  for (const file of files) {
    if (file.indexKind) {
      const set = kinds.get(file.indexKind) ?? new Set<string>()
      set.add(file.path)
      kinds.set(file.indexKind, set)
    }
    if (file.worktreeKind) {
      const set = kinds.get(file.worktreeKind) ?? new Set<string>()
      set.add(file.path)
      kinds.set(file.worktreeKind, set)
    }
  }

  return {
    projectKey: input.projectKey,
    isRepo: true,
    repoRoot: input.repoRoot,
    branch: input.parsed.branch,
    oid: input.parsed.oid,
    detached: input.parsed.detached,
    upstream: input.parsed.upstream,
    ahead: input.parsed.ahead,
    behind: input.parsed.behind,
    files,
    counts: {
      files: files.length,
      staged: files.filter((file) => !file.conflict && file.indexKind !== null).length,
      unstaged: files.filter((file) => !file.conflict && file.worktreeKind !== null).length,
      untracked: files.filter((file) => file.untracked).length,
      unmerged: files.filter((file) => file.conflict).length,
      modified: kinds.get('modified')?.size ?? 0,
      added: kinds.get('added')?.size ?? 0,
      deleted: kinds.get('deleted')?.size ?? 0,
      renamed: kinds.get('renamed')?.size ?? 0
    },
    truncated: input.parsed.truncated,
    scannedAt: Date.now()
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/gitGroup.test.ts`
Expected: PASS。

---

## Task 4: GitService 读操作

**Files:**
- Create: `tests/gitService.test.ts`
- Create: `src/main/git.ts`

- [ ] **Step 1: 写失败测试**

创建 `tests/gitService.test.ts`：

```ts
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ open: vi.fn(), reveal: vi.fn() }))
vi.mock('electron', () => ({
  shell: { openPath: mocks.open, showItemInFolder: mocks.reveal }
}))

const execFileAsync = promisify(execFile)
const dirs: string[] = []

afterEach(async () => {
  vi.clearAllMocks()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function hasGit(): Promise<boolean> {
  try {
    await execFileAsync('git', ['--version'], { windowsHide: true })
    return true
  } catch {
    return false
  }
}

async function git(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, { cwd, windowsHide: true })
}

async function repoFixture(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'csm-git-'))
  dirs.push(dir)
  await git(dir, ['init', '-q'])
  await git(dir, ['config', 'user.email', 'test@example.com'])
  await git(dir, ['config', 'user.name', 'Test'])
  await git(dir, ['config', 'core.autocrlf', 'false'])
  return dir
}

async function serviceFor(projectPath: string) {
  const { GitService } = await import('../src/main/git')
  return new GitService({
    resolveProjectPath: async (key) => (key === 'p1' ? projectPath : null)
  })
}

const available = await hasGit()
const describeGit = available ? describe : describe.skip

describeGit('GitService read', () => {
  it('reports modified and untracked files', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await writeFile(join(repo, 'b.txt'), 'new\n')

    const service = await serviceFor(repo)
    const status = await service.status('p1', true)

    expect(status.isRepo).toBe(true)
    expect(status.branch).toBeTruthy()
    expect(status.counts.files).toBe(2)
    const a = status.files.find((file) => file.path === 'a.txt')
    expect(a?.worktreeKind).toBe('modified')
    expect(a?.indexKind).toBeNull()
    const b = status.files.find((file) => file.path === 'b.txt')
    expect(b?.untracked).toBe(true)
  })

  it('splits staged and unstaged changes for the same file', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await git(repo, ['add', 'a.txt'])
    await writeFile(join(repo, 'a.txt'), 'three\n')

    const service = await serviceFor(repo)
    const status = await service.status('p1', true)
    const a = status.files.find((file) => file.path === 'a.txt')

    expect(a?.indexKind).toBe('modified')
    expect(a?.worktreeKind).toBe('modified')
    expect(status.counts.staged).toBe(1)
    expect(status.counts.unstaged).toBe(1)
  })

  it('returns staged, unstaged and untracked diffs', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await writeFile(join(repo, 'b.txt'), 'new\n')

    const service = await serviceFor(repo)
    const unstaged = await service.diff('p1', 'a.txt', 'unstaged')
    expect(unstaged.diff).toContain('+two')
    const untracked = await service.diff('p1', 'b.txt', 'untracked')
    expect(untracked.diff).toContain('+new')
  })

  it('reports a non-repository project', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'csm-git-'))
    dirs.push(dir)
    const service = await serviceFor(dir)
    const status = await service.status('p1', true)
    expect(status.isRepo).toBe(false)
    expect(status.error?.code).toBe('not-a-repo')
  })

  it('rejects diff for a path outside the current status', async () => {
    const repo = await repoFixture()
    const service = await serviceFor(repo)
    await service.status('p1', true)
    await expect(service.diff('p1', '../outside.txt', 'unstaged')).rejects.toThrow(
      '文件不在当前变更列表中'
    )
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/gitService.test.ts`
Expected: FAIL，提示无法找到模块 `../src/main/git`。

- [ ] **Step 3: 实现 `GitService` 读操作**

创建 `src/main/git.ts`（此步骤只实现读操作；写操作在 Task 5 添加）：

```ts
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { shell } from 'electron'
import type {
  ActionResult,
  GitDiff,
  GitDiffGroup,
  GitFileEntry,
  GitStatus
} from '@shared/types'
import { buildGitStatus } from './gitGroup'
import { parseNumstatZ, parsePorcelainV2 } from './gitPorcelain'
import { isPathInside } from './validation'

const execFileAsync = promisify(execFile)

const MAX_STATUS_BUFFER = 8 * 1024 * 1024
const MAX_DIFF_BUFFER = 2 * 1024 * 1024
const MAX_DIFF_LINES = 4000
const STATUS_TTL = 5000
const NEGATIVE_TTL = 60000
const REPO_ROOT_TTL = 60000

export type GitErrorCode = 'not-a-repo' | 'git-missing' | 'timeout' | 'failed'

export class GitError extends Error {
  constructor(
    readonly code: GitErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'GitError'
  }
}

export interface GitServiceOptions {
  resolveProjectPath: (projectKey: string) => Promise<string | null>
}

interface ExecResult {
  stdout: string
  stderr: string
  code: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/')
}

function scopeOf(repoRoot: string, projectPath: string): string {
  const rel = normalizePath(relative(repoRoot, projectPath))
  return rel === '' || rel === '.' ? '.' : rel
}

function pathsForEntry(entry: GitFileEntry): string[] {
  return entry.origPath ? [entry.path, entry.origPath] : [entry.path]
}

function validPaths(repoRoot: string, paths: string[]): boolean {
  return paths.every((path) =>
    Boolean(path) &&
    !path.includes('\0') &&
    isPathInside(repoRoot, resolve(repoRoot, path))
  )
}

export class GitService {
  private readonly repoRoots = new Map<string, { root: string | null; at: number }>()
  private readonly cache = new Map<string, { status: GitStatus; at: number; negative: boolean }>()
  private readonly whitelist = new Map<string, Map<string, GitFileEntry>>()
  private readonly inflight = new Map<string, Promise<GitStatus>>()
  private readonly locks = new Map<string, Promise<unknown>>()

  constructor(private readonly options: GitServiceOptions) {}

  async status(projectKey: string, force = false): Promise<GitStatus> {
    const cached = this.cache.get(projectKey)
    if (!force && cached) {
      const ttl = cached.negative ? NEGATIVE_TTL : STATUS_TTL
      if (Date.now() - cached.at < ttl) return cached.status
    }
    const existing = this.inflight.get(projectKey)
    if (existing) return existing

    const promise = this.loadStatus(projectKey).then((status) => {
      const negative =
        !status.isRepo &&
        (status.error?.code === 'not-a-repo' || status.error?.code === 'git-missing')
      this.cache.set(projectKey, { status, at: Date.now(), negative })
      const paths = new Map<string, GitFileEntry>()
      for (const file of status.files) {
        paths.set(file.path, file)
        if (file.origPath) paths.set(file.origPath, file)
      }
      this.whitelist.set(projectKey, paths)
      return status
    })

    this.inflight.set(projectKey, promise)
    void promise
      .finally(() => {
        if (this.inflight.get(projectKey) === promise) this.inflight.delete(projectKey)
      })
      .catch(() => undefined)
    return promise
  }

  async statusBatch(projectKeys: string[]): Promise<GitStatus[]> {
    const keys = [...new Set(projectKeys)].slice(0, 50)
    const results: GitStatus[] = []
    let cursor = 0
    const workers = Array.from({ length: Math.min(4, keys.length) }, async () => {
      while (cursor < keys.length) {
        const key = keys[cursor]
        cursor += 1
        results.push(await this.status(key))
      }
    })
    await Promise.all(workers)
    return results
  }

  async diff(projectKey: string, path: string, group: GitDiffGroup): Promise<GitDiff> {
    const status = this.cache.get(projectKey)?.status ?? (await this.status(projectKey, true))
    const entry = status.files.find((file) => file.path === path)
    if (!entry) throw new Error('文件不在当前变更列表中')
    const scope = await this.projectScope(projectKey)
    if (!scope) throw new Error('项目不是 Git 仓库')

    const absolute = resolve(scope.repoRoot, path)
    if (!validPaths(scope.repoRoot, [path])) throw new Error('非法文件路径')

    let args: string[]
    let allowFailure = false
    if (group === 'untracked') {
      const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null'
      args = [
        '-C', scope.repoRoot,
        '-c', 'core.fsmonitor=false',
        'diff', '--no-index', '--no-color', '--no-ext-diff', '--no-textconv', '-U3',
        '--', nullDevice, absolute
      ]
      allowFailure = true
    } else if (group === 'staged') {
      args = [
        '-C', scope.repoRoot,
        '-c', 'core.fsmonitor=false',
        'diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '-U3',
        '--', path
      ]
    } else {
      args = [
        '-C', scope.repoRoot,
        '-c', 'core.fsmonitor=false',
        'diff', '--no-color', '--no-ext-diff', '--no-textconv', '-U3',
        '--', path
      ]
    }

    const result = await this.exec(args, 10000, MAX_DIFF_BUFFER)
    if (result.code !== 0 && !(allowFailure && result.code === 1)) {
      throw new Error(result.stderr.trim() || '读取 diff 失败')
    }

    const raw = result.stdout
    const truncated = raw.length > MAX_DIFF_BUFFER || raw.split('\n').length > MAX_DIFF_LINES
    const diff = truncated ? raw.slice(0, MAX_DIFF_BUFFER) : raw
    let additions = 0
    let deletions = 0
    for (const line of diff.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) additions += 1
      else if (line.startsWith('-') && !line.startsWith('---')) deletions += 1
    }

    return {
      path,
      diff,
      binary: /Binary files .* differ|GIT binary patch/.test(diff),
      truncated,
      additions,
      deletions
    }
  }

  async fileAction(
    projectKey: string,
    path: string,
    action: 'open' | 'reveal'
  ): Promise<ActionResult> {
    const scope = await this.projectScope(projectKey)
    if (!scope) return { ok: false, message: '项目不是 Git 仓库' }
    const entry = this.whitelist.get(projectKey)?.get(path)
    if (!entry) return { ok: false, message: '文件不在当前变更列表中' }
    const absolute = resolve(scope.repoRoot, path)
    if (!validPaths(scope.repoRoot, [path])) return { ok: false, message: '非法文件路径' }
    if (action === 'open' && !existsSync(absolute)) {
      return { ok: false, message: '文件已不存在' }
    }
    if (action === 'reveal') {
      shell.showItemInFolder(absolute)
      return { ok: true }
    }
    const error = await shell.openPath(absolute)
    return error ? { ok: false, message: error } : { ok: true }
  }

  private async loadStatus(projectKey: string): Promise<GitStatus> {
    try {
      const projectPath = await this.options.resolveProjectPath(projectKey)
      if (!projectPath) return this.errorStatus(projectKey, 'failed', '项目路径未知')
      if (!existsSync(projectPath)) {
        return this.errorStatus(projectKey, 'failed', '项目文件夹不存在')
      }

      const repoRoot = await this.resolveRepoRoot(projectPath)
      if (!repoRoot) return this.errorStatus(projectKey, 'not-a-repo', '该项目不是 Git 仓库')

      const scope = scopeOf(repoRoot, projectPath)
      const statusResult = await this.exec(
        [
          '-C', repoRoot,
          '-c', 'core.fsmonitor=false',
          'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all',
          '--', scope
        ],
        6000,
        MAX_STATUS_BUFFER
      )
      if (statusResult.code !== 0) {
        return this.errorStatus(
          projectKey,
          'failed',
          statusResult.stderr.trim() || '读取 Git 状态失败'
        )
      }

      const parsed = parsePorcelainV2(statusResult.stdout)
      const [stagedResult, worktreeResult] = await Promise.all([
        this.exec(
          [
            '-C', repoRoot,
            '-c', 'core.fsmonitor=false',
            'diff', '--numstat', '-z', '--cached', '--', scope
          ],
          6000,
          MAX_STATUS_BUFFER
        ),
        this.exec(
          [
            '-C', repoRoot,
            '-c', 'core.fsmonitor=false',
            'diff', '--numstat', '-z', '--', scope
          ],
          6000,
          MAX_STATUS_BUFFER
        )
      ])

      return buildGitStatus({
        projectKey,
        repoRoot,
        parsed,
        stagedStats: stagedResult.code === 0 ? parseNumstatZ(stagedResult.stdout) : [],
        worktreeStats: worktreeResult.code === 0 ? parseNumstatZ(worktreeResult.stdout) : []
      })
    } catch (error) {
      const gitError =
        error instanceof GitError ? error : new GitError('failed', errorMessage(error))
      return this.errorStatus(projectKey, gitError.code, gitError.message)
    }
  }

  private async resolveRepoRoot(projectPath: string): Promise<string | null> {
    const cached = this.repoRoots.get(projectPath)
    if (cached && Date.now() - cached.at < REPO_ROOT_TTL) return cached.root
    const result = await this.exec(
      ['-C', projectPath, 'rev-parse', '--show-toplevel'],
      3000,
      1024 * 1024
    )
    const root = result.code === 0 ? result.stdout.trim() : null
    this.repoRoots.set(projectPath, { root, at: Date.now() })
    return root
  }

  private async projectScope(
    projectKey: string
  ): Promise<{ repoRoot: string; scope: string } | null> {
    const projectPath = await this.options.resolveProjectPath(projectKey)
    if (!projectPath || !existsSync(projectPath)) return null
    const repoRoot = await this.resolveRepoRoot(projectPath)
    if (!repoRoot) return null
    return { repoRoot, scope: scopeOf(repoRoot, projectPath) }
  }

  private errorStatus(
    projectKey: string,
    code: GitErrorCode,
    message: string
  ): GitStatus {
    return {
      projectKey,
      isRepo: false,
      branch: null,
      oid: null,
      detached: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      files: [],
      counts: {
        files: 0,
        staged: 0,
        unstaged: 0,
        untracked: 0,
        unmerged: 0,
        modified: 0,
        added: 0,
        deleted: 0,
        renamed: 0
      },
      truncated: false,
      error: { code, message },
      scannedAt: Date.now()
    }
  }

  private async exec(
    args: string[],
    timeout: number,
    maxBuffer: number
  ): Promise<ExecResult> {
    try {
      const { stdout, stderr } = await execFileAsync('git', args, {
        timeout,
        maxBuffer,
        windowsHide: true,
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
      })
      return { stdout, stderr, code: 0 }
    } catch (error) {
      const value = error as NodeJS.ErrnoException & {
        stdout?: string
        stderr?: string
        code?: number | string
        killed?: boolean
      }
      if (value.code === 'ENOENT') {
        throw new GitError('git-missing', '未检测到 Git，请安装后重试')
      }
      if (value.killed) throw new GitError('timeout', 'Git 命令执行超时')
      return {
        stdout: typeof value.stdout === 'string' ? value.stdout : '',
        stderr: typeof value.stderr === 'string' ? value.stderr : '',
        code: typeof value.code === 'number' ? value.code : 1
      }
    }
  }
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/gitService.test.ts`
Expected: PASS（若机器没有 Git，则测试整体跳过；本机已确认 Git 2.42 可用）。

---

## Task 5: GitService 写操作

**Files:**
- Modify: `tests/gitService.test.ts`
- Modify: `src/main/git.ts`

- [ ] **Step 1: 在测试文件中追加写操作用例**

在 `tests/gitService.test.ts` 的最后一个 `describeGit` 块内追加：

```ts
  it('stages and unstages a single file', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'b.txt'), 'new\n')

    const service = await serviceFor(repo)
    await service.status('p1', true)
    const staged = await service.stageFile('p1', 'b.txt')
    expect(staged.ok).toBe(true)

    let status = await service.status('p1', true)
    expect(status.files.find((file) => file.path === 'b.txt')?.indexKind).toBe('added')

    const unstaged = await service.unstageFile('p1', 'b.txt')
    expect(unstaged.ok).toBe(true)

    status = await service.status('p1', true)
    expect(status.files.find((file) => file.path === 'b.txt')?.untracked).toBe(true)
  })

  it('unstages files before the first commit', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'first.txt'), 'hello\n')
    const service = await serviceFor(repo)
    await service.status('p1', true)
    const staged = await service.stageFile('p1', 'first.txt')
    expect(staged.ok).toBe(true)
    await service.status('p1', true)

    const result = await service.unstageFile('p1', 'first.txt')
    expect(result.ok).toBe(true)
    const status = await service.status('p1', true)
    expect(status.files.find((file) => file.path === 'first.txt')?.untracked).toBe(true)
  })

  it('stages and unstages all changes', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await writeFile(join(repo, 'b.txt'), 'new\n')

    const service = await serviceFor(repo)
    const staged = await service.stageAll('p1')
    expect(staged.ok).toBe(true)
    let status = await service.status('p1', true)
    expect(status.counts.staged).toBe(2)

    const unstaged = await service.unstageAll('p1')
    expect(unstaged.ok).toBe(true)
    status = await service.status('p1', true)
    expect(status.counts.staged).toBe(0)
  })

  it('commits staged changes and returns a short hash', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'a.txt'), 'two\n')

    const service = await serviceFor(repo)
    await service.status('p1', true)
    await service.stageFile('p1', 'a.txt')
    await service.status('p1', true)

    const result = await service.commit('p1', 'update a', true)
    expect(result.ok).toBe(true)
    expect(result.commit).toMatch(/^[0-9a-f]+$/)

    const status = await service.status('p1', true)
    expect(status.counts.files).toBe(0)
  })

  it('rejects commits without staged changes or with an empty message', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])

    const service = await serviceFor(repo)
    const emptyMessage = await service.commit('p1', '   ', true)
    expect(emptyMessage.ok).toBe(false)

    const nothingStaged = await service.commit('p1', 'nothing', true)
    expect(nothingStaged.ok).toBe(false)
    expect(nothingStaged.message).toBe('没有已暂存的变更')
  })

  it('rejects paths outside the last status whitelist', async () => {
    const repo = await repoFixture()
    const service = await serviceFor(repo)
    await service.status('p1', true)
    const result = await service.stageFile('p1', '../outside.txt')
    expect(result.ok).toBe(false)
  })

  it('serializes concurrent stage operations', async () => {
    const repo = await repoFixture()
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await git(repo, ['add', 'a.txt'])
    await git(repo, ['commit', '-qm', 'init'])
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await writeFile(join(repo, 'b.txt'), 'new\n')

    const service = await serviceFor(repo)
    await service.status('p1', true)
    const [first, second] = await Promise.all([
      service.stageFile('p1', 'a.txt'),
      service.stageFile('p1', 'b.txt')
    ])
    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    const status = await service.status('p1', true)
    expect(status.counts.staged).toBe(2)
  })
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/gitService.test.ts`
Expected: FAIL，提示 `service.stageFile is not a function`。

- [ ] **Step 3: 在 `src/main/git.ts` 中加入写操作**

在 `fileAction` 方法之后、`loadStatus` 之前加入：

```ts
  async stageFile(projectKey: string, path: string): Promise<ActionResult> {
    return this.runLocked(projectKey, async () => {
      const scope = await this.projectScope(projectKey)
      if (!scope) return { ok: false, message: '项目不是 Git 仓库' }
      const entry = this.whitelist.get(projectKey)?.get(path)
      if (!entry) return { ok: false, message: '文件不在当前变更列表中' }
      const paths = pathsForEntry(entry)
      if (!validPaths(scope.repoRoot, paths)) return { ok: false, message: '非法文件路径' }

      const result = await this.exec(
        ['--literal-pathspecs', '-C', scope.repoRoot, 'add', '-A', '--', ...paths],
        15000,
        1024 * 1024
      )
      if (result.code !== 0) {
        return { ok: false, message: result.stderr.trim() || '暂存失败' }
      }
      this.invalidate(projectKey)
      return { ok: true }
    })
  }

  async unstageFile(projectKey: string, path: string): Promise<ActionResult> {
    return this.runLocked(projectKey, async () => {
      const scope = await this.projectScope(projectKey)
      if (!scope) return { ok: false, message: '项目不是 Git 仓库' }
      const entry = this.whitelist.get(projectKey)?.get(path)
      if (!entry || entry.indexKind === null) {
        return { ok: false, message: '该文件没有暂存变更' }
      }
      const paths = pathsForEntry(entry)
      if (!validPaths(scope.repoRoot, paths)) return { ok: false, message: '非法文件路径' }

      const result = await this.exec(
        ['--literal-pathspecs', '-C', scope.repoRoot, 'reset', '-q', 'HEAD', '--', ...paths],
        15000,
        1024 * 1024
      )
      if (result.code !== 0) {
        return { ok: false, message: result.stderr.trim() || '取消暂存失败' }
      }
      this.invalidate(projectKey)
      return { ok: true }
    })
  }

  async stageAll(projectKey: string): Promise<ActionResult> {
    return this.runLocked(projectKey, async () => {
      const status = await this.status(projectKey, true)
      if (!status.isRepo) {
        return { ok: false, message: status.error?.message ?? '项目不是 Git 仓库' }
      }
      const scope = await this.projectScope(projectKey)
      if (!scope) return { ok: false, message: '项目不是 Git 仓库' }

      const paths = status.files
        .filter((file) => !file.conflict && (file.untracked || file.worktreeKind !== null))
        .map((file) => file.path)
      if (paths.length === 0) return { ok: true, message: '没有可暂存的文件' }
      if (!validPaths(scope.repoRoot, paths)) return { ok: false, message: '非法文件路径' }

      for (let index = 0; index < paths.length; index += 100) {
        const chunk = paths.slice(index, index + 100)
        const result = await this.exec(
          ['--literal-pathspecs', '-C', scope.repoRoot, 'add', '-A', '--', ...chunk],
          15000,
          1024 * 1024
        )
        if (result.code !== 0) {
          return { ok: false, message: result.stderr.trim() || '暂存失败' }
        }
      }
      this.invalidate(projectKey)
      return { ok: true }
    })
  }

  async unstageAll(projectKey: string): Promise<ActionResult> {
    return this.runLocked(projectKey, async () => {
      const scope = await this.projectScope(projectKey)
      if (!scope) return { ok: false, message: '项目不是 Git 仓库' }
      const result = await this.exec(
        ['--literal-pathspecs', '-C', scope.repoRoot, 'reset', '-q', 'HEAD', '--', scope.scope],
        15000,
        1024 * 1024
      )
      if (result.code !== 0) {
        return { ok: false, message: result.stderr.trim() || '取消暂存失败' }
      }
      this.invalidate(projectKey)
      return { ok: true }
    })
  }

  async commit(
    projectKey: string,
    message: string,
    skipHooks: boolean
  ): Promise<GitCommitResult> {
    const text = message.trim()
    if (!text) return { ok: false, message: '请填写提交说明' }
    if (text.length > 8000) return { ok: false, message: '提交说明过长' }
    if (text.includes('\0')) return { ok: false, message: '提交说明包含非法字符' }

    return this.runLocked(projectKey, async () => {
      const scope = await this.projectScope(projectKey)
      if (!scope) return { ok: false, message: '项目不是 Git 仓库' }
      const status = await this.status(projectKey, true)
      if (!status.isRepo) {
        return { ok: false, message: status.error?.message ?? '项目不是 Git 仓库' }
      }
      if (status.counts.unmerged > 0) {
        return { ok: false, message: '存在未解决的冲突，无法提交' }
      }
      if (status.counts.staged === 0) {
        return { ok: false, message: '没有已暂存的变更' }
      }

      const args = [
        '--literal-pathspecs', '-C', scope.repoRoot,
        '-c', 'core.fsmonitor=false',
        'commit', '-m', text
      ]
      if (skipHooks) args.push('--no-verify')

      const result = await this.exec(args, 120000, 4 * 1024 * 1024)
      if (result.code !== 0) {
        return {
          ok: false,
          message: result.stderr.trim() || result.stdout.trim() || '提交失败'
        }
      }

      this.invalidate(projectKey)
      const hash = await this.exec(
        ['-C', scope.repoRoot, 'rev-parse', '--short', 'HEAD'],
        3000,
        1024 * 1024
      )
      return { ok: true, commit: hash.code === 0 ? hash.stdout.trim() : undefined }
    })
  }

  private invalidate(projectKey: string): void {
    this.cache.delete(projectKey)
    this.whitelist.delete(projectKey)
  }

  private runLocked<T>(projectKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(projectKey) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(fn)
    this.locks.set(projectKey, run)
    void run
      .finally(() => {
        if (this.locks.get(projectKey) === run) this.locks.delete(projectKey)
      })
      .catch(() => undefined)
    return run
  }
```

并在文件顶部类型导入中加入 `GitCommitResult`：

```ts
import type {
  ActionResult,
  GitCommitResult,
  GitDiff,
  GitDiffGroup,
  GitFileEntry,
  GitStatus
} from '@shared/types'
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npx vitest run tests/gitService.test.ts`
Expected: PASS。

---

## Task 6: 主进程接线与 preload

**Files:**
- Modify: `src/preload/index.ts`
- Modify: `src/main/ipc.ts`
- Modify: `src/main/index.ts`

- [ ] **Step 1: 在 `src/preload/index.ts` 的 `api` 对象中加入方法**

在 `updateSettings` 之前加入：

```ts
  getGitStatus: (projectKey, force) =>
    ipcRenderer.invoke(IPC.gitStatus, projectKey, force),
  getGitStatuses: (projectKeys) =>
    ipcRenderer.invoke(IPC.gitStatusBatch, projectKeys),
  getGitDiff: (projectKey, path, group) =>
    ipcRenderer.invoke(IPC.gitDiff, projectKey, path, group),
  gitFileAction: (projectKey, path, action) =>
    ipcRenderer.invoke(IPC.gitFileAction, projectKey, path, action),
  stageGitFile: (projectKey, path) =>
    ipcRenderer.invoke(IPC.gitStageFile, projectKey, path),
  unstageGitFile: (projectKey, path) =>
    ipcRenderer.invoke(IPC.gitUnstageFile, projectKey, path),
  stageAllGit: (projectKey) => ipcRenderer.invoke(IPC.gitStageAll, projectKey),
  unstageAllGit: (projectKey) => ipcRenderer.invoke(IPC.gitUnstageAll, projectKey),
  commitGit: (projectKey, message, skipHooks) =>
    ipcRenderer.invoke(IPC.gitCommit, projectKey, message, skipHooks),
```

- [ ] **Step 2: 在 `src/main/ipc.ts` 中加入参数校验与处理器**

在文件顶部加入导入：

```ts
import type { GitService } from './git'
import type { GitDiffGroup } from '@shared/types'
```

在 `registerIpc` 参数列表末尾加入：

```ts
  git?: GitService
```

在 `requireClaudeMd` 之后加入：

```ts
  const requireGit = (): GitService => {
    if (!git) throw new Error('Git 服务未启动')
    return git
  }
```

在 `IPC.settingsUpdate` 处理器之前加入：

```ts
  ipcMain.handle(IPC.gitStatus, (_event, projectKey: unknown, force: unknown) => {
    if (force !== undefined && typeof force !== 'boolean') throw new Error('非法刷新参数')
    return requireGit().status(requireString(projectKey, 'projectKey'), force === true)
  })

  ipcMain.handle(IPC.gitStatusBatch, (_event, keys: unknown) => {
    if (
      !Array.isArray(keys) ||
      keys.length === 0 ||
      keys.length > 50 ||
      !keys.every((key) => typeof key === 'string')
    ) {
      throw new Error('非法批量 Git 参数')
    }
    return requireGit().statusBatch(keys)
  })

  ipcMain.handle(
    IPC.gitDiff,
    (_event, projectKey: unknown, path: unknown, group: unknown) => {
      if (
        group !== 'staged' &&
        group !== 'unstaged' &&
        group !== 'untracked' &&
        group !== 'conflict'
      ) {
        throw new Error('非法 diff 分组')
      }
      return requireGit().diff(
        requireString(projectKey, 'projectKey'),
        requireString(path, 'path'),
        group as GitDiffGroup
      )
    }
  )

  ipcMain.handle(
    IPC.gitFileAction,
    (_event, projectKey: unknown, path: unknown, action: unknown) => {
      if (action !== 'open' && action !== 'reveal') throw new Error('非法文件操作')
      return requireGit().fileAction(
        requireString(projectKey, 'projectKey'),
        requireString(path, 'path'),
        action
      )
    }
  )

  ipcMain.handle(IPC.gitStageFile, (_event, projectKey: unknown, path: unknown) =>
    requireGit().stageFile(requireString(projectKey, 'projectKey'), requireString(path, 'path'))
  )

  ipcMain.handle(IPC.gitUnstageFile, (_event, projectKey: unknown, path: unknown) =>
    requireGit().unstageFile(requireString(projectKey, 'projectKey'), requireString(path, 'path'))
  )

  ipcMain.handle(IPC.gitStageAll, (_event, projectKey: unknown) =>
    requireGit().stageAll(requireString(projectKey, 'projectKey'))
  )

  ipcMain.handle(IPC.gitUnstageAll, (_event, projectKey: unknown) =>
    requireGit().unstageAll(requireString(projectKey, 'projectKey'))
  )

  ipcMain.handle(
    IPC.gitCommit,
    (_event, projectKey: unknown, message: unknown, skipHooks: unknown) => {
      if (typeof message !== 'string') throw new Error('非法提交说明')
      if (typeof skipHooks !== 'boolean') throw new Error('非法钩子参数')
      return requireGit().commit(
        requireString(projectKey, 'projectKey'),
        message,
        skipHooks
      )
    }
  )
```

- [ ] **Step 3: 在 `src/main/index.ts` 中构造并传入服务**

在 `claudeMd` 构造之后加入：

```ts
const git = new GitService({
  resolveProjectPath: (projectKey) => services.getProjectPath(projectKey)
})
```

并在 `registerIpc` 调用的 `claudeMd` 之后传入 `git`：

```ts
      scheduledTasks,
      claudeMd,
      git
```

顶部导入加入：

```ts
import { GitService } from './git'
```

- [ ] **Step 4: 运行类型检查**

Run: `npm run typecheck`
Expected: PASS。

---

## Task 7: 渲染层 store 与刷新辅助

**Files:**
- Modify: `src/renderer/src/store.ts`
- Create: `src/renderer/src/lib/git.ts`
- Create: `tests/rendererGit.test.ts`

- [ ] **Step 1: 写失败测试**

创建 `tests/rendererGit.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import type { Snapshot } from '@shared/types'
import { activeProjectKeys, gitErrorMessage } from '../src/renderer/src/lib/git'

function snapshotWithSessions(
  sessions: Array<{ key: string; projectKey: string; source: string; id: string }>
): Snapshot {
  return {
    projects: [],
    sessions: sessions.map((session) => ({
      ...session,
      projectPath: '',
      title: '',
      titleSource: 'fallback',
      createdAt: 0,
      updatedAt: 0,
      messageCount: 0,
      sizeBytes: 0,
      favorite: false,
      cwdExists: true,
      hasSidecar: false,
      promptCount: 0
    })),
    scannedAt: 0,
    skippedFiles: 0,
    dataRoot: '',
    dataRootExists: true,
    historyFileExists: false,
    transcriptCount: 0,
    historyOnlyCount: 0,
    settings: {
      loadHistory: false,
      minimizeToTray: true,
      desktopNotifications: true,
      terminalCopyOnSelect: true,
      terminalRightClickPaste: true,
      theme: 'system',
      defaultPermissionMode: 'follow',
      terminalFontSize: 13,
      sessionClickAction: 'continue'
    }
  } as Snapshot
}

describe('activeProjectKeys', () => {
  it('deduplicates transcript projects and excludes archived sessions', () => {
    const snapshot = snapshotWithSessions([
      { key: 'k1', projectKey: 'p1', source: 'transcript', id: 'id1' },
      { key: 'k2', projectKey: 'p1', source: 'transcript', id: 'id2' },
      { key: 'k3', projectKey: 'p2', source: 'transcript', id: 'id3' },
      { key: 'k4', projectKey: 'p3', source: 'history', id: 'id4' }
    ])
    expect(activeProjectKeys(snapshot, ['id2'])).toEqual(['p1', 'p2'])
    expect(activeProjectKeys(null, [])).toEqual([])
  })
})

describe('gitErrorMessage', () => {
  it('stringifies unknown errors', () => {
    expect(gitErrorMessage(new Error('boom'))).toBe('boom')
    expect(gitErrorMessage('bad')).toBe('bad')
  })
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npx vitest run tests/rendererGit.test.ts`
Expected: FAIL，提示无法找到模块 `../src/renderer/src/lib/git`。

- [ ] **Step 3: 创建 `src/renderer/src/lib/git.ts`**

```ts
import type { GitStatus, Snapshot } from '@shared/types'
import { useStore } from '../store'

export function activeProjectKeys(
  snapshot: Snapshot | null,
  archived: string[]
): string[] {
  if (!snapshot) return []
  const keys = new Set<string>()
  for (const session of snapshot.sessions) {
    if (session.source !== 'transcript') continue
    if (archived.includes(session.id) || archived.includes(session.key)) continue
    keys.add(session.projectKey)
  }
  return [...keys]
}

export function gitErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function refreshGitStatuses(projectKeys: string[]): Promise<void> {
  if (projectKeys.length === 0) return
  try {
    const statuses = await window.api.getGitStatuses(projectKeys)
    useStore.getState().setGitStatuses(statuses)
  } catch {
    // 徽章是尽力而为；具体错误在打开面板时展示。
  }
}

export async function refreshGitProject(
  projectKey: string,
  force = false
): Promise<GitStatus | null> {
  try {
    const status = await window.api.getGitStatus(projectKey, force)
    useStore.getState().setGitStatuses([status])
    return status
  } catch (error) {
    useStore.getState().showToast({
      kind: 'error',
      message: `读取 Git 状态失败：${gitErrorMessage(error)}`
    })
    return null
  }
}
```

- [ ] **Step 4: 在 `src/renderer/src/store.ts` 中加入状态**

导入类型加入 `GitStatus`：

```ts
import type {
  ClaudeMdScope,
  GitStatus,
  HistoryDetail,
  SearchResponse,
  SessionDetail,
  Snapshot,
  TerminalActivity,
  TerminalPermissionMode
} from '@shared/types'
```

在 `AppState` 接口中加入字段：

```ts
  gitStatuses: Record<string, GitStatus>
  gitPanelProject: string | null
```

在方法声明中加入：

```ts
  setGitStatuses: (statuses: GitStatus[]) => void
  openGitPanel: (projectKey: string) => void
  closeGitPanel: () => void
```

在 store 初始值中加入：

```ts
  gitStatuses: {},
  gitPanelProject: null,
```

在 `setSettingsOpen` 附近加入实现：

```ts
  setGitStatuses: (statuses) =>
    set((state) => {
      const gitStatuses = { ...state.gitStatuses }
      for (const status of statuses) gitStatuses[status.projectKey] = status
      return { gitStatuses }
    }),
  openGitPanel: (gitPanelProject) => set({ gitPanelProject }),
  closeGitPanel: () => set({ gitPanelProject: null }),
```

- [ ] **Step 5: 运行测试与类型检查**

Run: `npx vitest run tests/rendererGit.test.ts`
Expected: PASS。

Run: `npm run typecheck`
Expected: PASS。

---

## Task 8: 项目栏徽章与右键菜单

**Files:**
- Modify: `src/renderer/src/components/ProjectRail.tsx`
- Modify: `src/renderer/src/styles/app.css`

- [ ] **Step 1: 在 `ProjectRail.tsx` 中加入 store 读取**

在 `lucide-react` 导入中加入 `GitBranch`（保留现有图标）：

```ts
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Layers,
  MessageSquarePlus,
  Plus,
  Star,
  Terminal,
  Trash2
} from 'lucide-react'
```

在组件内加入：

```ts
  const gitStatuses = useStore((state) => state.gitStatuses)
  const openGitPanel = useStore((state) => state.openGitPanel)
```

- [ ] **Step 2: 加入徽章辅助函数**

在 `ProjectRail` 组件内、`return` 之前加入：

```tsx
  const gitBadge = (projectKey: string): React.JSX.Element | null => {
    const status = gitStatuses[projectKey]
    if (!status?.isRepo || status.counts.files === 0) return null
    const kind =
      status.counts.unmerged > 0
        ? 'conflict'
        : status.counts.staged + status.counts.unstaged > 0
          ? 'tracked'
          : 'untracked'
    return (
      <button
        className={`rail-git-badge ${kind}`}
        title={`已暂存 ${status.counts.staged} · 未暂存 ${status.counts.unstaged} · 未跟踪 ${status.counts.untracked} · 冲突 ${status.counts.unmerged}`}
        aria-label={`查看 Git 变更，共 ${status.counts.files} 个文件`}
        onClick={(event) => {
          event.stopPropagation()
          openGitPanel(projectKey)
        }}
      >
        ●{status.counts.files}
      </button>
    )
  }
```

- [ ] **Step 3: 在项目行中渲染徽章**

在 `rail-project-main` 按钮之后、`{project.path && (` 的聊天按钮之前加入：

```tsx
              {gitBadge(project.key)}
```

完整位置示意：

```tsx
              </button>
              {gitBadge(project.key)}
              {project.path && (
                <button
                  className="rail-project-open rail-project-chat"
```

- [ ] **Step 4: 在右键菜单中加入入口**

在“编辑 CLAUDE.md”按钮之后、`<div className="context-separator" />` 之前加入：

```tsx
            <button
              role="menuitem"
              onClick={() => {
                openGitPanel(contextMenu.project.key)
                closeContextMenu()
              }}
            >
              <GitBranch size={14} />
              查看 Git 变更
            </button>
```

- [ ] **Step 5: 在 `app.css` 中加入徽章样式**

在 `.rail-project-open` 相关样式之后加入：

```css
.rail-git-badge {
  flex-shrink: 0;
  padding: 1px 6px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
  cursor: pointer;
}
.rail-git-badge.tracked {
  color: var(--warning);
  background: var(--warning-soft);
  border-color: color-mix(in srgb, var(--warning) 35%, transparent);
}
.rail-git-badge.untracked {
  color: var(--accent);
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 30%, transparent);
}
.rail-git-badge.conflict {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
}
.rail-git-badge:hover {
  filter: brightness(0.96);
}
```

- [ ] **Step 6: 类型检查**

Run: `npm run typecheck`
Expected: PASS。

---

## Task 9: Git 面板

**Files:**
- Create: `src/renderer/src/components/GitPanel.tsx`
- Modify: `src/renderer/src/styles/app.css`

- [ ] **Step 1: 创建 `src/renderer/src/components/GitPanel.tsx`**

```tsx
import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Minus,
  Plus,
  RefreshCw,
  X
} from 'lucide-react'
import type { ActionResult, GitDiff, GitDiffGroup, GitFileEntry } from '@shared/types'
import { useStore } from '../store'
import { gitErrorMessage, refreshGitProject } from '../lib/git'

interface DiffState {
  loading?: boolean
  diff?: GitDiff
  error?: string
}

const GROUPS: Array<{ key: GitDiffGroup; title: string }> = [
  { key: 'conflict', title: '冲突' },
  { key: 'staged', title: '已暂存' },
  { key: 'unstaged', title: '未暂存' },
  { key: 'untracked', title: '未跟踪' }
]

function letter(kind: GitFileEntry['indexKind'], group: GitDiffGroup): string {
  if (group === 'untracked') return '?'
  if (group === 'conflict') return 'U'
  switch (kind) {
    case 'modified':
      return 'M'
    case 'added':
      return 'A'
    case 'deleted':
      return 'D'
    case 'renamed':
      return 'R'
    case 'copied':
      return 'C'
    case 'typechange':
      return 'T'
    default:
      return '·'
  }
}

function splitPath(path: string): { dir: string; name: string } {
  const index = path.lastIndexOf('/')
  return index === -1
    ? { dir: '', name: path }
    : { dir: path.slice(0, index + 1), name: path.slice(index + 1) }
}

function diffLineClass(line: string): string {
  if (
    line.startsWith('+++') ||
    line.startsWith('---') ||
    line.startsWith('diff --git') ||
    line.startsWith('index ') ||
    line.startsWith('new file') ||
    line.startsWith('deleted file') ||
    line.startsWith('similarity ') ||
    line.startsWith('rename ')
  ) {
    return 'meta'
  }
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'del'
  return ''
}

function DiffView({ diff }: { diff: GitDiff }): React.JSX.Element {
  if (diff.binary) return <div className="git-diff-note">二进制文件，无法预览</div>
  if (!diff.diff.trim()) return <div className="git-diff-note">没有可显示的内容</div>
  return (
    <div className="git-diff-wrap">
      <pre className="git-diff">
        {diff.diff.split('\n').map((line, index) => (
          <div key={index} className={`git-diff-line ${diffLineClass(line)}`}>
            {line || ' '}
          </div>
        ))}
      </pre>
      {diff.truncated && <div className="git-diff-note">内容过大，已截断</div>}
    </div>
  )
}

export default function GitPanel(): React.JSX.Element | null {
  const projectKey = useStore((state) => state.gitPanelProject)
  const status = useStore((state) =>
    state.gitPanelProject ? state.gitStatuses[state.gitPanelProject] : undefined
  )
  const project = useStore((state) =>
    state.gitPanelProject
      ? state.snapshot?.projects.find((item) => item.key === state.gitPanelProject) ?? null
      : null
  )
  const closeGitPanel = useStore((state) => state.closeGitPanel)
  const showToast = useStore((state) => state.showToast)

  const panelRef = useRef<HTMLElement>(null)
  const [message, setMessage] = useState('')
  const [skipHooks, setSkipHooks] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [diffs, setDiffs] = useState<Record<string, DiffState>>({})

  useEffect(() => {
    setMessage('')
    setSkipHooks(false)
    setError(null)
    setExpanded({})
    setDiffs({})
  }, [projectKey])

  useEffect(() => {
    if (!projectKey) return undefined
    void refreshGitProject(projectKey)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshGitProject(projectKey)
    }, 5000)
    return () => window.clearInterval(timer)
  }, [projectKey])

  useEffect(() => {
    if (!projectKey) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeGitPanel()
    }
    document.addEventListener('keydown', onKeyDown)
    panelRef.current?.focus()
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [projectKey, closeGitPanel])

  if (!projectKey) return null

  const runAction = async (
    id: string,
    action: () => Promise<ActionResult>,
    success: string
  ): Promise<void> => {
    setBusy(id)
    setError(null)
    try {
      const result = await action()
      if (!result.ok) {
        setError(result.message ?? '操作失败')
        return
      }
      await refreshGitProject(projectKey, true)
      if (success) showToast({ kind: 'success', message: success })
    } catch (caught) {
      setError(gitErrorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  const toggleDiff = async (group: GitDiffGroup, entry: GitFileEntry): Promise<void> => {
    const id = `${group}:${entry.path}`
    const open = !expanded[id]
    setExpanded((value) => ({ ...value, [id]: open }))
    if (!open || diffs[id]?.diff || diffs[id]?.loading) return
    setDiffs((value) => ({ ...value, [id]: { loading: true } }))
    try {
      const diff = await window.api.getGitDiff(projectKey, entry.path, group)
      setDiffs((value) => ({ ...value, [id]: { diff } }))
    } catch (caught) {
      setDiffs((value) => ({ ...value, [id]: { error: gitErrorMessage(caught) } }))
    }
  }

  const fileAction = async (
    entry: GitFileEntry,
    action: 'open' | 'reveal'
  ): Promise<void> => {
    try {
      const result = await window.api.gitFileAction(projectKey, entry.path, action)
      if (!result.ok) showToast({ kind: 'error', message: result.message ?? '操作失败' })
    } catch (caught) {
      showToast({ kind: 'error', message: gitErrorMessage(caught) })
    }
  }

  const submit = async (): Promise<void> => {
    if (!canCommit) return
    setBusy('commit')
    setError(null)
    try {
      const result = await window.api.commitGit(projectKey, message, skipHooks)
      if (!result.ok) {
        setError(result.message ?? '提交失败')
        return
      }
      setMessage('')
      await refreshGitProject(projectKey, true)
      showToast({
        kind: 'success',
        message: result.commit ? `已提交 ${result.commit}` : '提交成功'
      })
    } catch (caught) {
      setError(gitErrorMessage(caught))
    } finally {
      setBusy(null)
    }
  }

  const filesFor = (group: GitDiffGroup): GitFileEntry[] => {
    if (!status) return []
    if (group === 'conflict') return status.files.filter((file) => file.conflict)
    if (group === 'untracked') return status.files.filter((file) => file.untracked)
    if (group === 'staged') {
      return status.files.filter((file) => !file.conflict && file.indexKind !== null)
    }
    return status.files.filter((file) => !file.conflict && file.worktreeKind !== null)
  }

  const canCommit =
    Boolean(status?.isRepo) &&
    (status?.counts.staged ?? 0) > 0 &&
    (status?.counts.unmerged ?? 0) === 0 &&
    message.trim().length > 0 &&
    !busy

  const renderRows = (group: GitDiffGroup): React.JSX.Element => {
    const files = filesFor(group)
    if (files.length === 0) return <div className="git-group-empty">没有文件</div>
    return (
      <div className="git-file-list">
        {files.map((entry) => {
          const id = `${group}:${entry.path}`
          const open = Boolean(expanded[id])
          const diffState = diffs[id]
          const stats =
            group === 'staged'
              ? { additions: entry.stagedAdditions, deletions: entry.stagedDeletions }
              : group === 'unstaged'
                ? { additions: entry.worktreeAdditions, deletions: entry.worktreeDeletions }
                : {}
          const deleted =
            entry.indexKind === 'deleted' || entry.worktreeKind === 'deleted'
          const path = splitPath(entry.path)
          return (
            <div className="git-file-row" key={id}>
              <button
                className="git-file-main"
                title="展开或收起 diff"
                onClick={() => void toggleDiff(group, entry)}
              >
                {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span className={`git-file-letter ${group}`}>
                  {letter(
                    group === 'staged' ? entry.indexKind : entry.worktreeKind,
                    group
                  )}
                </span>
                <span className="git-file-path">
                  <span className="git-file-dir">{path.dir}</span>
                  <span className="git-file-name">{path.name}</span>
                  {entry.origPath && (
                    <span className="git-file-orig"> ← {entry.origPath}</span>
                  )}
                </span>
                {entry.binary && <span className="git-file-binary">二进制</span>}
                {stats.additions !== undefined && (
                  <span className="git-file-stat add">+{stats.additions}</span>
                )}
                {stats.deletions !== undefined && (
                  <span className="git-file-stat del">-{stats.deletions}</span>
                )}
              </button>
              <div className="git-file-actions">
                {group === 'conflict' && (
                  <button
                    className="git-row-action"
                    title="标记已解决（暂存）"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void runAction(
                        `stage:${entry.path}`,
                        () => window.api.stageGitFile(projectKey, entry.path),
                        '已标记为已解决'
                      )
                    }
                  >
                    <Check size={13} />
                  </button>
                )}
                {(group === 'unstaged' || group === 'untracked') && (
                  <button
                    className="git-row-action"
                    title="暂存"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void runAction(
                        `stage:${entry.path}`,
                        () => window.api.stageGitFile(projectKey, entry.path),
                        '已暂存'
                      )
                    }
                  >
                    <Plus size={13} />
                  </button>
                )}
                {group === 'staged' && (
                  <button
                    className="git-row-action"
                    title="取消暂存"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void runAction(
                        `unstage:${entry.path}`,
                        () => window.api.unstageGitFile(projectKey, entry.path),
                        '已取消暂存'
                      )
                    }
                  >
                    <Minus size={13} />
                  </button>
                )}
                <button
                  className="git-row-action"
                  title={deleted ? '文件已删除' : '打开文件'}
                  disabled={deleted}
                  onClick={() => void fileAction(entry, 'open')}
                >
                  <ExternalLink size={13} />
                </button>
                <button
                  className="git-row-action"
                  title="在资源管理器中显示"
                  onClick={() => void fileAction(entry, 'reveal')}
                >
                  <FolderOpen size={13} />
                </button>
              </div>
              {open && (
                <div className="git-diff-area">
                  {diffState?.loading && <div className="git-diff-note">正在读取 diff…</div>}
                  {diffState?.error && <div className="git-diff-note error">{diffState.error}</div>}
                  {diffState?.diff && <DiffView diff={diffState.diff} />}
                </div>
              )}
            </div>
          )
        })}
      </div>
    )
  }

  const fatal =
    status && (!status.isRepo || status.error)
      ? status.error?.message ?? '无法读取 Git 状态'
      : null

  return (
    <div
      className="git-panel-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) closeGitPanel()
      }}
    >
      <aside
        className="git-panel"
        ref={panelRef}
        tabIndex={-1}
        aria-label="Git 变更"
      >
        <header className="git-panel-header">
          <div className="git-panel-title">
            <GitBranch size={15} />
            <strong>{project?.name ?? projectKey}</strong>
            {status?.isRepo && (
              <span
                className="git-branch-chip"
                title={status.upstream ? `上游 ${status.upstream}` : '没有上游分支'}
              >
                {status.detached
                  ? `HEAD@${status.oid?.slice(0, 7) ?? '?'}`
                  : status.branch ?? '未知分支'}
              </span>
            )}
            {status?.isRepo && status.upstream && (
              <span className="git-ahead-behind">
                ↑{status.ahead} ↓{status.behind}
              </span>
            )}
          </div>
          <div className="git-panel-header-actions">
            <button
              className="icon-button"
              title="刷新"
              disabled={Boolean(busy)}
              onClick={() => void refreshGitProject(projectKey, true)}
            >
              <RefreshCw size={14} />
            </button>
            <button className="icon-button" title="关闭" onClick={closeGitPanel}>
              <X size={14} />
            </button>
          </div>
        </header>

        {!status && <div className="git-panel-state">正在读取 Git 状态…</div>}

        {fatal && (
          <div className="git-panel-state error">
            <p>{fatal}</p>
            <button
              className="btn"
              onClick={() => void refreshGitProject(projectKey, true)}
            >
              重试
            </button>
          </div>
        )}

        {status?.isRepo && !status.error && (
          <div className="git-panel-body">
            <p className="git-summary">
              {status.counts.files} 个文件变更 · 已暂存 {status.counts.staged} · 未暂存{' '}
              {status.counts.unstaged} · 未跟踪 {status.counts.untracked}
              {status.counts.unmerged > 0 ? ` · 冲突 ${status.counts.unmerged}` : ''}
            </p>

            {status.truncated && (
              <p className="git-panel-hint">文件过多，仅显示前一部分。</p>
            )}

            <div className="git-bulk-actions">
              <button
                className="btn"
                disabled={
                  Boolean(busy) ||
                  status.counts.unstaged + status.counts.untracked === 0
                }
                onClick={() =>
                  void runAction(
                    'stage-all',
                    () => window.api.stageAllGit(projectKey),
                    '已暂存全部可暂存文件'
                  )
                }
              >
                全部暂存
              </button>
              <button
                className="btn"
                disabled={Boolean(busy) || status.counts.staged === 0}
                onClick={() =>
                  void runAction(
                    'unstage-all',
                    () => window.api.unstageAllGit(projectKey),
                    '已取消全部暂存'
                  )
                }
              >
                全部取消暂存
              </button>
            </div>

            {status.counts.files === 0 ? (
              <div className="git-panel-state">工作区没有未提交的变更</div>
            ) : (
              GROUPS.map((group) => {
                const files = filesFor(group.key)
                if (files.length === 0) return null
                return (
                  <section className="git-group" key={group.key}>
                    <h3 className="git-group-title">
                      {group.title}
                      <span className="git-group-count">{files.length}</span>
                    </h3>
                    {renderRows(group.key)}
                  </section>
                )
              })
            )}

            <section className="git-commit">
              <label className="git-commit-label" htmlFor="git-commit-message">
                提交说明
              </label>
              <textarea
                id="git-commit-message"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="描述本次提交…"
                onKeyDown={(event) => {
                  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault()
                    void submit()
                  }
                }}
              />
              <label className="git-commit-hook">
                <input
                  type="checkbox"
                  checked={skipHooks}
                  onChange={(event) => setSkipHooks(event.target.checked)}
                />
                跳过 Git 钩子
              </label>
              {status.counts.unmerged > 0 && (
                <p className="git-panel-hint error">请先解决冲突后再提交。</p>
              )}
              {error && <pre className="git-commit-error">{error}</pre>}
              <div className="git-commit-actions">
                <span className="git-commit-hint">
                  {status.counts.staged} 个文件已暂存 · Ctrl/Cmd + Enter 提交
                </span>
                <button
                  className="btn primary"
                  disabled={!canCommit}
                  onClick={() => void submit()}
                >
                  {busy === 'commit' ? '提交中…' : '提交已暂存内容'}
                </button>
              </div>
            </section>
          </div>
        )}
      </aside>
    </div>
  )
}
```

- [ ] **Step 2: 在 `app.css` 末尾加入面板样式**

```css
.git-panel-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  justify-content: flex-end;
  background: rgba(0, 0, 0, 0.18);
}
.git-panel {
  width: min(620px, 46vw);
  min-width: 360px;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--panel);
  border-left: 1px solid var(--border);
  box-shadow: -16px 0 48px rgba(0, 0, 0, 0.22);
  outline: none;
}
.git-panel-header {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--panel-2);
}
.git-panel-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.git-panel-title strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.git-branch-chip {
  flex-shrink: 0;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 7px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
}
.git-ahead-behind {
  flex-shrink: 0;
  color: var(--muted);
  font-size: 11px;
}
.git-panel-header-actions {
  display: flex;
  gap: 6px;
}
.git-panel-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
}
.git-summary {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12px;
}
.git-panel-hint {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 11.5px;
}
.git-panel-hint.error,
.git-panel-state.error {
  color: var(--danger);
}
.git-panel-state {
  padding: 24px 16px;
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}
.git-panel-state .btn {
  margin-top: 10px;
}
.git-bulk-actions {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
.git-group {
  margin-bottom: 14px;
}
.git-group-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 6px;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.git-group-count {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--panel-2);
  color: var(--muted);
  font-size: 10.5px;
}
.git-group-empty {
  padding: 6px 8px;
  color: var(--muted);
  font-size: 11.5px;
}
.git-file-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
.git-file-row {
  border-bottom: 1px solid var(--border);
}
.git-file-row:last-child {
  border-bottom: 0;
}
.git-file-row:hover {
  background: var(--panel-2);
}
.git-file-main {
  width: 100%;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.git-file-main > svg {
  flex-shrink: 0;
  color: var(--muted);
}
.git-file-letter {
  flex-shrink: 0;
  width: 16px;
  font-family: Consolas, monospace;
  font-weight: 700;
  text-align: center;
}
.git-file-letter.staged,
.git-file-letter.unstaged {
  color: var(--warning);
}
.git-file-letter.untracked {
  color: var(--accent);
}
.git-file-letter.conflict {
  color: var(--danger);
}
.git-file-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.git-file-dir {
  color: var(--muted);
}
.git-file-name {
  font-weight: 600;
}
.git-file-orig {
  color: var(--muted);
  font-size: 11px;
}
.git-file-binary {
  flex-shrink: 0;
  color: var(--muted);
  font-size: 10.5px;
}
.git-file-stat {
  flex-shrink: 0;
  font-family: Consolas, monospace;
  font-size: 11px;
}
.git-file-stat.add {
  color: var(--success);
}
.git-file-stat.del {
  color: var(--danger);
}
.git-file-actions {
  display: flex;
  gap: 2px;
  padding: 0 6px 6px 30px;
}
.git-row-action {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
}
.git-row-action:hover:not(:disabled) {
  border-color: var(--border);
  background: var(--panel);
  color: var(--text);
}
.git-row-action:disabled {
  opacity: 0.4;
  cursor: default;
}
.git-diff-area {
  border-top: 1px solid var(--border);
  background: var(--bg);
}
.git-diff-wrap {
  max-height: 360px;
  overflow: auto;
}
.git-diff {
  margin: 0;
  padding: 6px 0;
  font-family: Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.5;
}
.git-diff-line {
  padding: 0 10px;
  white-space: pre;
}
.git-diff-line.add {
  background: color-mix(in srgb, var(--success) 12%, transparent);
  color: var(--success);
}
.git-diff-line.del {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
  color: var(--danger);
}
.git-diff-line.hunk {
  color: var(--accent);
}
.git-diff-line.meta {
  color: var(--muted);
}
.git-diff-note {
  padding: 8px 10px;
  color: var(--muted);
  font-size: 11.5px;
}
.git-diff-note.error {
  color: var(--danger);
}
.git-commit {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.git-commit-label {
  display: block;
  margin-bottom: 6px;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 600;
}
.git-commit textarea {
  width: 100%;
  min-height: 74px;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.5;
}
.git-commit textarea:focus {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}
.git-commit-hook {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 0;
  color: var(--muted);
  font-size: 11.5px;
}
.git-commit-error {
  max-height: 140px;
  overflow: auto;
  margin: 8px 0;
  padding: 8px;
  border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border));
  border-radius: 6px;
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  color: var(--danger);
  font-family: Consolas, monospace;
  font-size: 11px;
  white-space: pre-wrap;
}
.git-commit-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.git-commit-hint {
  color: var(--muted);
  font-size: 11px;
}
```

- [ ] **Step 3: 类型检查**

Run: `npm run typecheck`
Expected: PASS。

---

## Task 10: App 集成与最终验证

**Files:**
- Modify: `src/renderer/src/App.tsx`

- [ ] **Step 1: 在 `App.tsx` 中导入面板和刷新辅助**

```ts
import GitPanel from './components/GitPanel'
import { activeProjectKeys, refreshGitStatuses } from './lib/git'
```

- [ ] **Step 2: 加入 store 读取**

```ts
  const archived = useStore((state) => state.archived)
  const gitPanelProject = useStore((state) => state.gitPanelProject)
```

- [ ] **Step 3: 加入徽章轮询与面板关闭逻辑**

在已有的 `useEffect` 之后加入：

```ts
  useEffect(() => {
    const refresh = (): void => {
      if (document.visibilityState !== 'visible') return
      const state = useStore.getState()
      void refreshGitStatuses(activeProjectKeys(state.snapshot, state.archived))
    }
    refresh()
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [snapshot?.scannedAt, archived])

  useEffect(() => {
    if (
      gitPanelProject &&
      snapshot &&
      !snapshot.projects.some((project) => project.key === gitPanelProject)
    ) {
      useStore.getState().closeGitPanel()
    }
  }, [gitPanelProject, snapshot])
```

- [ ] **Step 4: 挂载面板**

在 `<ScheduledTasksDialog />` 之后加入：

```tsx
      <GitPanel />
```

- [ ] **Step 5: 类型检查**

Run: `npm run typecheck`
Expected: PASS。

- [ ] **Step 6: 运行全量测试**

Run: `npm test`
Expected: 全部通过（Git 相关测试在本机 Git 可用时执行）。

- [ ] **Step 7: 手工验证**

Run: `npm run dev`

检查清单：

- [ ] 项目栏出现 `●N` 徽章，鼠标悬停显示分组明细。
- [ ] 点击徽章打开右侧面板，分支、ahead/behind、摘要正确。
- [ ] 展开“未暂存”文件能看到 diff；展开“未跟踪”文件能看到新增内容。
- [ ] 点击 `+` 后文件移动到“已暂存”，徽章同步更新。
- [ ] 点击 `−` 后文件回到“未暂存”。
- [ ] “全部暂存 / 全部取消暂存”生效。
- [ ] 输入提交说明并提交，toast 显示短哈希，状态清空。
- [ ] 非 Git 仓库项目打开面板显示“该项目不是 Git 仓库”。
- [ ] 关闭面板后按 `Esc` 不再报错，重新打开状态正常。
- [ ] 切换项目时面板内容切换，提交说明被清空。

---

## 自检记录

- **Spec 覆盖：** 状态读取、分支/上游、四组文件、diff、暂存/取消暂存、全部暂存、提交、跳过钩子、刷新策略、空/错状态、路径白名单、安全开关均有对应任务。
- **占位符：** 无 TBD/TODO；每个代码步骤给出完整实现。
- **类型一致性：** `GitStatus.oid` 在类型、构建函数和面板中一致；`GitDiffGroup` 用于 IPC、服务与面板；`setGitStatuses` 名称在 store 与调用处一致。
- **提交策略：** 因工作区已有未提交改动，计划不执行 `git commit`；完成标准为类型检查、测试与手工验证通过。