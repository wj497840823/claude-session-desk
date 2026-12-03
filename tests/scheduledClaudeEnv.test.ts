import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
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

describe('scheduled Claude launch environment', () => {
  it('passes the configured environment to Claude runs', async () => {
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
      "fs.writeFileSync(path.join(__dirname, 'env.txt'), String(process.env.CSM_TEST_FLAG))",
      "console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fake' }))",
      "console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done' }))"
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
    service.setClaudeEnv({ CSM_TEST_FLAG: 'on' })

    const task = await service.create({
      name: '环境变量任务',
      enabled: true,
      projectPath: project,
      type: 'claude',
      prompt: 'do it',
      permissionMode: 'plan',
      sessionMode: 'new',
      schedule: { kind: 'interval', minutes: 60 }
    })
    await service.runNow(task.id)
    await waitFor(() => service.list().find((item) => item.id === task.id)?.lastRun?.status === 'success')

    expect(await readFile(join(bin, 'env.txt'), 'utf8')).toBe('on')
  })
})