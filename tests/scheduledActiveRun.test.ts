import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ScheduledTaskService } from '../src/main/scheduledTasks'
import { tempDir } from './helpers'

const dirs: string[] = []
const services: ScheduledTaskService[] = []
const previousCli = process.env.CLAUDE_CLI_PATH

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  if (previousCli === undefined) delete process.env.CLAUDE_CLI_PATH
  else process.env.CLAUDE_CLI_PATH = previousCli
})

async function waitFor(check: () => boolean, timeout = 10_000): Promise<void> {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Timed out waiting for scheduled task state')
}

describe('scheduled task active run', () => {
  it('exposes the running run and its live log until it finishes', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const project = join(dir, 'project')
    const bin = join(dir, 'bin')
    const userData = join(dir, 'config')
    await mkdir(project)
    await mkdir(bin)
    await writeFile(join(bin, 'fake-claude.cjs'), [
      "const fs = require('node:fs')",
      "const path = require('node:path')",
      "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
      "const release = path.join(__dirname, 'release')",
      "const started = Date.now()",
      "const timer = setInterval(() => {",
      "  if (fs.existsSync(release) || Date.now() - started > 15000) {",
      "    clearInterval(timer)",
      "    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }))",
      "  }",
      "}, 20)"
    ].join('\n'), 'utf8')
    await writeFile(
      join(bin, 'fake-claude.cmd'),
      '@echo off\r\nnode "%~dp0fake-claude.cjs" %*\r\n',
      'utf8'
    )
    process.env.CLAUDE_CLI_PATH = join(bin, 'fake-claude.cmd')

    const service = new ScheduledTaskService({ userData, tickMs: 60_000 })
    services.push(service)
    await service.initialize()
    const task = await service.create({
      name: '实时日志任务',
      enabled: true,
      projectPath: project,
      type: 'claude',
      prompt: 'do it',
      permissionMode: 'plan',
      sessionMode: 'new',
      schedule: { kind: 'interval', minutes: 60 }
    })

    await service.runNow(task.id)
    await waitFor(() => service.activeRun(task.id) !== null)
    const active = service.activeRun(task.id)!
    expect(active.id).toBeTruthy()
    expect(active.startedAt).toBeGreaterThan(0)
    expect(await service.readActiveLog(task.id)).toContain(task.name)

    await writeFile(join(bin, 'release'), '1')
    await waitFor(() => service.list().find((item) => item.id === task.id)?.running === false)

    expect(service.activeRun(task.id)).toBeNull()
    expect(await service.readActiveLog(task.id)).toBe('')
    const runs = service.runs(task.id)
    expect(runs).toHaveLength(1)
    expect((await service.readLog(task.id, runs[0].id)).content).toContain(task.name)
  })
})