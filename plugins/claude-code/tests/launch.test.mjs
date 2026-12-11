/**
 * launch.mjs 的 SessionStart 与启动参数测试。
 *
 * 关键契约：约定注入与 runtime 校验解耦；--check 无论校验成功还是失败，
 * stdout 都恰好一行合法 JSON 且退出码为 0；正常启动分支 stdout 保持为空，
 * 校验失败才返回 1；spawn 参数在 Windows 上带 --via=wsl。
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { RuntimeBootstrapError } from '../lib/runtime.mjs'
import {
  buildSpawnPlan,
  buildViaArgs,
  isMainModule,
  resolveDataHome,
  runLaunch,
  startServer,
} from '../scripts/launch.mjs'

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const POLICY = readFileSync(join(PACKAGE_ROOT, 'POLICY.md'), 'utf8')

/** 收集 stdout 写入，便于断言「恰好一次」。 */
function captureStdout() {
  const writes = []
  return { writes, write: text => writes.push(text) }
}

// --check 是 SessionStart 钩子：宿主可能把非 0 退出当成错误并丢掉 stdout。
// 所以校验失败也只记日志、返回 0；错误通过 stderr 与 launch.log 暴露。
test('--check 在校验失败时仍恰好注入一次约定，并以 0 退出', async () => {
  const { writes, write } = captureStdout()
  const logs = []
  const exitCode = await runLaunch({
    checkOnly: true,
    log: message => logs.push(message),
    writeStdout: write,
    prepare: async () => {
      throw new RuntimeBootstrapError('runtime 缺失')
    },
  })

  assert.equal(writes.length, 1, 'stdout 只能写一次')
  const payload = JSON.parse(writes[0])
  assert.equal(payload.hookSpecificOutput.hookEventName, 'SessionStart')
  assert.equal(payload.hookSpecificOutput.additionalContext, POLICY)
  assert.equal(writes[0].trim().split('\n').length, 1, 'stdout 必须恰好一行')
  assert.equal(exitCode, 0)
  assert.ok(logs.some(line => line.includes('tmux MCP 未能启动')))
})

test('--check 在校验成功时恰好注入一次约定，并以 0 退出', async () => {
  const { writes, write } = captureStdout()
  let prepared = 0
  const exitCode = await runLaunch({
    checkOnly: true,
    log: () => {},
    writeStdout: write,
    prepare: async () => {
      prepared += 1
      return '/fake/runtime.cjs'
    },
  })

  assert.equal(prepared, 1, '校验仍然执行')
  assert.equal(writes.length, 1, 'stdout 只能写一次')
  const payload = JSON.parse(writes[0])
  assert.equal(payload.hookSpecificOutput.additionalContext, POLICY)
  assert.equal(exitCode, 0)
})

test('正常启动分支不写 stdout，且保持 prepare -> start 的顺序', async () => {
  const { writes, write } = captureStdout()
  const events = []
  const exitCode = await runLaunch({
    checkOnly: false,
    log: () => {},
    writeStdout: write,
    prepare: async () => {
      events.push('prepare')
      return '/fake/runtime.cjs'
    },
    start: runtimePath => {
      events.push(`start:${runtimePath}`)
    },
  })

  assert.deepEqual(events, ['prepare', 'start:/fake/runtime.cjs'])
  assert.equal(writes.length, 0, '正常启动分支 stdout 必须为空')
  assert.equal(exitCode, 0)
})

test('正常启动分支在校验失败时返回 1（MCP 确实起不来）', async () => {
  const { writes, write } = captureStdout()
  const logs = []
  const exitCode = await runLaunch({
    checkOnly: false,
    log: message => logs.push(message),
    writeStdout: write,
    prepare: async () => {
      throw new RuntimeBootstrapError('runtime 缺失')
    },
  })

  assert.equal(exitCode, 1)
  assert.equal(writes.length, 0, '正常启动分支 stdout 必须为空')
  assert.ok(logs.some(line => line.includes('tmux MCP 未能启动')))
})

test('spawn 计划：Linux 直接跑 runtime，Windows 加 --via=wsl', () => {
  const linux = buildSpawnPlan({ runtimePath: '/fake/runtime.cjs', platform: 'linux' })
  assert.equal(linux.command, process.execPath)
  assert.deepEqual(linux.args, ['/fake/runtime.cjs'])
  assert.equal(linux.options.stdio, 'inherit')
  assert.equal(linux.options.env.TMUX_MCP_CLIENT, 'cc')
  assert.equal(linux.options.env.ELECTRON_RUN_AS_NODE, '1')
  assert.match(linux.options.cwd, /plugins[\\/]claude-code$/)

  const windows = buildSpawnPlan({ runtimePath: 'C:\\runtime.cjs', platform: 'win32', env: {} })
  assert.deepEqual(windows.args, ['C:\\runtime.cjs', '--via=wsl'])
})

test('显式 via 优先于平台默认值', () => {
  assert.deepEqual(buildViaArgs('native', 'win32'), ['--via=native'])
  assert.deepEqual(buildViaArgs('  wsl  ', 'linux'), ['--via=wsl'])
  assert.deepEqual(buildViaArgs('   ', 'linux'), [])

  const plan = buildSpawnPlan({
    runtimePath: '/fake/runtime.cjs',
    platform: 'win32',
    env: { TMUX_MCP_VIA: 'native' },
  })
  assert.deepEqual(plan.args, ['/fake/runtime.cjs', '--via=native'])
})

test('startServer 用计划参数 spawn，并转发退出码', () => {
  const calls = []
  const child = new EventEmitter()
  child.kill = () => {}

  const returned = startServer('/fake/runtime.cjs', () => {}, (command, args, options) => {
    calls.push({ command, args, options })
    return child
  })

  assert.equal(returned, child)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, process.execPath)
  assert.deepEqual(calls[0].args, ['/fake/runtime.cjs'])
  assert.equal(calls[0].options.env.TMUX_MCP_CLIENT, 'cc')

  child.emit('exit', 0, null)
  assert.equal(process.exitCode, 0)
})

test('isMainModule 在测试进程里为 false（import 不会触发 main）', () => {
  assert.equal(isMainModule(), false)
})

test('resolveDataHome 支持 TMUX_MCP_DATA_HOME 覆盖', () => {
  assert.equal(
    resolveDataHome({ TMUX_MCP_DATA_HOME: '/tmp/tmux-mcp-test' }, '/home/user'),
    '/tmp/tmux-mcp-test',
  )
  assert.equal(resolveDataHome({}, '/home/user'), join('/home/user', '.claude'))
  assert.equal(resolveDataHome({ TMUX_MCP_DATA_HOME: '   ' }, '/home/user'), join('/home/user', '.claude'))
})