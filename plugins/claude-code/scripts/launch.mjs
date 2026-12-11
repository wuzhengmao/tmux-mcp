#!/usr/bin/env node
/**
 * Claude Code 插件的 MCP 启动器。
 *
 * Claude Code 拉起本进程后，本进程只做三件事：
 *   1. 校验包内单文件 runtime（存在、版本戳、sha256、Node >= 20）；
 *   2. `--check` 分支输出 SessionStart additionalContext（POLICY.md 全文）；
 *   3. 正常分支 spawn runtime，stdio 直通给 Claude Code。
 *
 * 不需要 venv、不需要 pip、不需要联网：MCP server 已经是 esbuild 打好的
 * `runtime/tmux-mcp-server.cjs`。
 *
 * 诊断日志同时写 stderr 与 `<dataHome>/tmux-mcp/logs/launch.log`：
 * GUI / 非交互会话里 stderr 不一定看得到，排障时直接看文件。
 *
 *   node scripts/launch.mjs           # 正常启动 MCP server
 *   node scripts/launch.mjs --check   # 校验 runtime 并输出 SessionStart 附加上下文
 *
 * @module cc-tmux-mcp/launch
 */

import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { RuntimeBootstrapError, ensureRuntime } from '../lib/runtime.mjs'

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const RUNTIME_CJS = join(PACKAGE_ROOT, 'runtime', 'tmux-mcp-server.cjs')
const POLICY_MD = join(PACKAGE_ROOT, 'POLICY.md')
const CHECK_ONLY = process.argv.includes('--check')

/**
 * 数据根目录：默认 `~/.claude`，可用 TMUX_MCP_DATA_HOME 覆盖（测试/离线环境用）。
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [home]
 * @returns {string}
 */
export function resolveDataHome(env = process.env, home = homedir()) {
  const configured = env.TMUX_MCP_DATA_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  return join(home, '.claude')
}

/**
 * 建一个同时写 stderr 与日志文件的记录函数。
 *
 * @param {string} dataHome
 * @param {{ write: (text: string) => unknown }} [stderr]
 * @returns {(message: string) => void}
 */
export function createLogger(dataHome, stderr = process.stderr) {
  const logFile = join(dataHome, 'tmux-mcp', 'logs', 'launch.log')
  let fileReady = true
  try {
    mkdirSync(dirname(logFile), { recursive: true })
  } catch {
    fileReady = false
  }
  return (message) => {
    const line = `${new Date().toISOString()} ${message}`
    try {
      stderr.write(`[tmux-mcp] ${message}\n`)
    } catch {
      // stderr 不可写不影响主流程
    }
    if (!fileReady) return
    try {
      appendFileSync(logFile, `${line}\n`, 'utf8')
    } catch {
      fileReady = false
    }
  }
}

/**
 * 生成 MCP server 的 `--via` 参数。
 *
 * - 显式 via（参数或 `TMUX_MCP_VIA`）→ `--via=<via>`；
 * - Windows 默认 `--via=wsl`（本机 tmux 在 WSL 里）；
 * - 其它平台不加参数（server 自己按 native 走）。
 *
 * @param {string | undefined} via
 * @param {NodeJS.Platform} [platform]
 * @returns {string[]}
 */
export function buildViaArgs(via, platform = process.platform) {
  const normalized = typeof via === 'string' ? via.trim() : ''
  if (normalized !== '') return [`--via=${normalized}`]
  return platform === 'win32' ? ['--via=wsl'] : []
}

/**
 * 计算 spawn 计划。抽成纯函数，测试可以直接断言参数，不用真的起进程。
 *
 * @param {object} [options]
 * @param {string} [options.runtimePath]
 * @param {string} [options.execPath]
 * @param {string} [options.packageRoot]
 * @param {NodeJS.Platform} [options.platform]
 * @param {Record<string, string | undefined>} [options.env]
 * @param {string} [options.via]
 * @returns {{ command: string, args: string[], options: object }}
 */
export function buildSpawnPlan(options = {}) {
  const {
    runtimePath = RUNTIME_CJS,
    execPath = process.execPath,
    packageRoot = PACKAGE_ROOT,
    platform = process.platform,
    env = process.env,
    via = env.TMUX_MCP_VIA,
  } = options

  return {
    command: execPath,
    args: [runtimePath, ...buildViaArgs(via, platform)],
    options: {
      stdio: 'inherit',
      windowsHide: true,
      cwd: packageRoot,
      env: {
        ...env,
        // Claude Code 自带 CLAUDECODE；显式声明是为了防止宿主清理环境变量后
        // MCP server 侧认不出客户端。
        TMUX_MCP_CLIENT: 'cc',
        // DSH / Electron 外壳拉起的 Node 需要这个变量才按 Node 模式执行。
        ELECTRON_RUN_AS_NODE: '1',
      },
    },
  }
}

/**
 * 校验运行时并返回 runtime 路径。
 *
 * @param {(message: string) => void} log
 * @returns {string}
 */
export function prepareRuntime(log) {
  try {
    const { runtimePath, version } = ensureRuntime({ packageRoot: PACKAGE_ROOT, log })
    log(`运行时已就绪：${runtimePath} version=${version}`)
    return runtimePath
  } catch (error) {
    if (error instanceof RuntimeBootstrapError) throw error
    throw new RuntimeBootstrapError(
      `读取 MCP 运行时时出错：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * SessionStart 钩子的附加上下文。
 *
 * 只在 `--check` 分支调用：正常启动时 stdout 是 MCP 的 JSON-RPC 通道，
 * 这里绝不能写入任何字节。失败只记 stderr，不改变退出码。
 *
 * @param {(message: string) => void} log
 * @param {(text: string) => void} [write]
 * @returns {void}
 */
export function emitSessionContext(log, write = (text) => process.stdout.write(text)) {
  let text
  try {
    text = readFileSync(POLICY_MD, 'utf8')
  } catch (error) {
    log(`读取常驻约定失败，跳过注入：${error instanceof Error ? error.message : String(error)}`)
    return
  }
  if (text.trim() === '') {
    log('常驻约定为空，跳过注入')
    return
  }

  try {
    const payload = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: text,
      },
    })
    write(`${payload}\n`)
    log(`已注入 SessionStart additionalContext chars=${text.length}`)
  } catch (error) {
    log(`输出常驻约定失败，跳过注入：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * 启动 MCP server，stdio 直通。
 *
 * @param {string} runtimePath
 * @param {(message: string) => void} log
 * @param {typeof spawn} [spawnImpl] 测试可注入
 * @returns {import('node:child_process').ChildProcess}
 */
export function startServer(runtimePath, log, spawnImpl = spawn) {
  const plan = buildSpawnPlan({ runtimePath })

  const child = spawnImpl(plan.command, plan.args, plan.options)

  child.on('error', (error) => {
    log(`启动 MCP runtime 失败：${error.message}`)
    process.exitCode = 1
  })
  child.on('exit', (code, signal) => {
    process.exitCode = code ?? (signal === null ? 1 : 0)
  })

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      try {
        child.kill(signal)
      } catch {
        // 子进程已退出
      }
    })
  }

  return child
}

/**
 * 执行一次启动流程。
 *
 * `--check` 分支先输出约定、再校验 runtime：约定与 MCP 无关，校验失败只记日志
 * 并返回 0，绝不能连带吞掉 stdout 里的那段 JSON，也不能让 SessionStart 钩子报错。
 * 正常启动分支不写 stdout；那里的 runtime 失败才返回 1。
 *
 * @param {object} [options]
 * @param {boolean} [options.checkOnly]
 * @param {(message: string) => void} [options.log]
 * @param {(log: (message: string) => void) => string | Promise<string>} [options.prepare]
 * @param {(log: (message: string) => void, write: (text: string) => void) => void} [options.emitContext]
 * @param {(runtimePath: string, log: (message: string) => void) => unknown} [options.start]
 * @param {(text: string) => void} [options.writeStdout]
 * @returns {Promise<number>} 退出码
 */
export async function runLaunch(options = {}) {
  const {
    checkOnly = CHECK_ONLY,
    log = createLogger(resolveDataHome()),
    prepare = prepareRuntime,
    emitContext = emitSessionContext,
    start = startServer,
    writeStdout = (text) => process.stdout.write(text),
  } = options

  const logFailure = (error) => {
    if (error instanceof RuntimeBootstrapError) {
      log(`tmux MCP 未能启动：${error.message}`)
    } else {
      log(`tmux MCP 启动失败：${error instanceof Error ? error.stack ?? error.message : String(error)}`)
    }
  }

  if (checkOnly) {
    // 先注入约定，再校验。--check 是 SessionStart 钩子，失败只记日志，
    // 退出码恒为 0；否则宿主可能把已经写出的约定当成错误输出丢弃或弹窗。
    emitContext(log, writeStdout)
    try {
      await prepare(log)
    } catch (error) {
      logFailure(error)
    }
    return 0
  }

  try {
    const runtimePath = await prepare(log)
    start(runtimePath, log)
    return 0
  } catch (error) {
    logFailure(error)
    return 1
  }
}

async function main() {
  const exitCode = await runLaunch()
  if (exitCode !== 0) process.exitCode = exitCode
}

/**
 * 只有作为脚本直接运行时才执行 main；测试 import 本模块时不能触发真实启动。
 * 用 realpath 比较，避免 Windows 盘符大小写或软链接造成误判。
 *
 * @returns {boolean}
 */
export function isMainModule() {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainModule()) await main()