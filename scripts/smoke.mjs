#!/usr/bin/env node
/**
 * 真实 tmux 冒烟：验证 execute-command → get-command-result 的完整链路。
 *
 * 重点回归「多行输出丢第一行」：命令 `printf 'alpha\nbeta\ngamma\n'` 的
 * 输出必须是 alpha、beta、gamma 三行且顺序正确。只操作自己创建的
 * `mcp-smoke-<pid>-<随机>` session，结束时只 kill 这一个，绝不碰用户已有 session。
 *
 *   npm run smoke
 *
 * @module tmux-mcp/scripts/smoke
 */

import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import {
  checkCommandStatus,
  createSession,
  executeCommand,
  killSession,
  listPanes,
  listWindows,
  setShellConfig,
  setTmuxPrefix,
} from '../build/tmux.js'

setShellConfig({ type: process.env.TMUX_MCP_SHELL_TYPE ?? 'bash' })
setTmuxPrefix(['tmux'])

const suffix = `${process.pid}-${Date.now().toString(36)}`
const sessionName = `mcp-smoke-${suffix}`

/** 轮询到命令完成，最多等 15 秒。 */
async function waitForResult(commandId) {
  let command = null
  for (let attempt = 0; attempt < 150; attempt += 1) {
    command = await checkCommandStatus(commandId)
    assert.ok(command !== null, 'get-command-result 找不到刚下发的命令')
    if (command.status !== 'pending') return command
    await delay(100)
  }
  throw new Error(`命令在 15 秒内没有完成：${command?.result ?? '无输出'}`)
}

console.log(`[smoke] 创建临时 session：${sessionName}`)
const session = await createSession(sessionName)
assert.ok(session !== null, 'create-session 失败')

try {
  const windows = await listWindows(session.id)
  assert.ok(windows.length > 0, '新 session 没有 window')
  const panes = await listPanes(windows[0].id)
  assert.ok(panes.length > 0, '新 window 没有 pane')
  const paneId = panes[0].id
  console.log(`[smoke] 使用 pane：${paneId}`)

  // 回归 1：多行输出不得丢第一行。
  const multiId = await executeCommand(paneId, "printf 'alpha\\nbeta\\ngamma\\n'")
  const multi = await waitForResult(multiId)
  const lines = (multi.result ?? '').split('\n')
  assert.equal(multi.status, 'completed', `期望 completed，实际 ${multi.status}`)
  assert.equal(multi.exitCode, 0, `期望退出码 0，实际 ${multi.exitCode}`)
  assert.deepEqual(lines, ['alpha', 'beta', 'gamma'], `多行输出不正确：${JSON.stringify(multi.result)}`)
  console.log('[smoke] ✓ 多行输出完整：alpha / beta / gamma（首行未丢）')

  // 回归 2：非 0 退出码与两行输出。
  const failId = await executeCommand(paneId, "printf 'first\\nsecond\\n'; (exit 3)")
  const failure = await waitForResult(failId)
  assert.equal(failure.status, 'error', `期望 error，实际 ${failure.status}`)
  assert.equal(failure.exitCode, 3, `期望退出码 3，实际 ${failure.exitCode}`)
  assert.deepEqual((failure.result ?? '').split('\n'), ['first', 'second'])
  console.log('[smoke] ✓ 非 0 退出码 3 且两行输出完整')

  // 回归 3：慢命令刚下发时不能把上一条命令的结果当成自己的。
  const slowId = await executeCommand(paneId, "sleep 1; printf 'slow-first\\nslow-second\\n'")
  const early = await checkCommandStatus(slowId)
  assert.equal(early.status, 'pending', `慢命令被提前判定完成：${JSON.stringify(early.result)}`)
  const slow = await waitForResult(slowId)
  assert.deepEqual((slow.result ?? '').split('\n'), ['slow-first', 'slow-second'])
  console.log('[smoke] ✓ 慢命令不会被上一条命令的标记提前判定完成')

  // 回归 4：单行与特殊字符（引号、$、百分号）走 send-keys -l -- 不经过 shell 拼接。
  const tricky = `printf '%s\\n' "it's 100% \\$HOME"`
  const trickyId = await executeCommand(paneId, tricky)
  const trickyResult = await waitForResult(trickyId)
  assert.equal(trickyResult.status, 'completed')
  assert.match(trickyResult.result ?? '', /it's 100% \$HOME/)
  console.log('[smoke] ✓ 引号 / 百分号 / 美元符号原样到达 shell')
} finally {
  await killSession(session.id)
  console.log(`[smoke] 已清理临时 session：${sessionName}`)
}

console.log('[smoke] 全部通过')