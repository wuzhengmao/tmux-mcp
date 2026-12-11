#!/usr/bin/env node
/**
 * stdio 探针：直接启动打包产物，按 MCP 协议走 initialize + tools/list，
 * 确认工具清单完整后退出。用于验证 `runtime/tmux-mcp-server.cjs` 真的能跑。
 *
 *   node scripts/probe.mjs [目标文件]
 *
 * @module tmux-mcp/scripts/probe
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const target = process.argv[2] ?? join(REPO_ROOT, 'runtime', 'tmux-mcp-server.cjs')

const EXPECTED_TOOLS = [
  'list-sessions',
  'find-session',
  'list-windows',
  'list-panes',
  'capture-pane',
  'create-session',
  'create-window',
  'split-pane',
  'kill-session',
  'kill-window',
  'kill-pane',
  'execute-command',
  'get-command-result',
]

if (!existsSync(target)) {
  console.error(`✗ 找不到探针目标：${target}\n  先运行 npm run bundle`)
  process.exit(1)
}

const child = spawn(process.execPath, [target], {
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
})

/** @type {string} */
let buffer = ''
const pending = new Map()
let initialized = false

const timeout = setTimeout(() => {
  console.error('✗ 探针超时：15 秒内没有拿到 tools/list 响应')
  child.kill()
  process.exit(1)
}, 15_000)

/**
 * 发送一条 JSON-RPC 消息。
 * @param {object} message
 */
function send(message) {
  child.stdin.write(`${JSON.stringify(message)}\n`)
}

child.stdout.setEncoding('utf8')
child.stdout.on('data', chunk => {
  buffer += chunk
  let newline
  while ((newline = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (line === '') continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      console.error(`✗ 非 JSON 输出：${line.slice(0, 200)}`)
      continue
    }
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
})

child.on('error', error => {
  console.error(`✗ 启动失败：${error.message}`)
  process.exit(1)
})

child.on('exit', code => {
  if (!initialized) {
    console.error(`✗ 进程提前退出 code=${code}`)
    process.exit(1)
  }
})

/** 发送请求并等待同 id 的响应。 */
function request(message) {
  return new Promise((resolve, reject) => {
    pending.set(message.id, resolve)
    send(message)
    setTimeout(() => {
      if (pending.delete(message.id)) reject(new Error(`请求 ${message.id} 超时`))
    }, 10_000)
  })
}

try {
  const init = await request({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'tmux-mcp-probe', version: '0.0.0' },
    },
  })
  if (init.error !== undefined) throw new Error(`initialize 失败：${JSON.stringify(init.error)}`)
  console.log(`✓ initialize：${init.result.serverInfo.name}@${init.result.serverInfo.version}`)

  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })

  const list = await request({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  if (list.error !== undefined) throw new Error(`tools/list 失败：${JSON.stringify(list.error)}`)

  const names = list.result.tools.map(tool => tool.name).sort()
  const expected = [...EXPECTED_TOOLS].sort()
  const missing = expected.filter(name => !names.includes(name))
  const extra = names.filter(name => !expected.includes(name))

  if (missing.length > 0) throw new Error(`缺少工具：${missing.join(', ')}`)
  if (extra.length > 0) throw new Error(`出现未预期工具：${extra.join(', ')}`)
  if (names.length !== expected.length) {
    throw new Error(`工具数量不对：期望 ${expected.length}，实际 ${names.length}`)
  }

  initialized = true
  console.log(`✓ tools/list：${names.length} 个工具全部存在`)
  console.log(`  ${names.join(', ')}`)
  clearTimeout(timeout)
  child.kill()
  process.exit(0)
} catch (error) {
  clearTimeout(timeout)
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
  child.kill()
  process.exit(1)
}