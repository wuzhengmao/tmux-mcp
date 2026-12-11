/**
 * 运行时开箱校验。
 *
 * 与 termius 的 provision.mjs 不同，这里**不建 venv、不装依赖、不联网**：
 * MCP server 已经被 esbuild 打成单文件 CJS（`runtime/tmux-mcp-server.cjs`），
 * 随 npm 包分发。本模块只负责确认：
 *   1. runtime 文件存在且非空；
 *   2. 文件末尾的版本戳与插件声明的 tmuxMcpVersion 一致；
 *   3. 戳里的 sha256 与正文一致；
 *   4. 当前 Node 主版本 >= 20。
 *
 * 校验失败抛 RuntimeBootstrapError（中文、可操作），启动器只记日志、不 throw，
 * 避免 MCP 启动失败连带 skill 失效。
 *
 * @module cc-tmux-mcp/runtime
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** 本包的 npm 包名，用于错误提示。 */
const PACKAGE_NAME = 'cc-tmux-mcp'

/** runtime 单文件在包内的相对路径。 */
export const RUNTIME_RELATIVE_PATH = join('runtime', 'tmux-mcp-server.cjs')

/** 允许运行的最低 Node 主版本。 */
export const MIN_NODE_MAJOR = 20

/**
 * 版本戳一行：`// tmux-mcp-bundle version=0.2.2 sha256=<64 位十六进制>`。
 * 只认行首行尾，避免正文里恰好出现类似文本时误判。
 */
const STAMP_PATTERN = /^\/\/ tmux-mcp-bundle version=(\S+) sha256=([0-9a-f]{64})$/m

/** 引导失败时抛出，调用方据此给出可操作的提示而不是堆栈。 */
export class RuntimeBootstrapError extends Error {
  /**
   * @param {string} message 面向人的一句话说明
   */
  constructor(message) {
    super(message)
    this.name = 'RuntimeBootstrapError'
  }
}

/**
 * 从 bundle 文本里解析版本戳。
 *
 * @param {string} text runtime 文件全文
 * @returns {{ version: string, sha256: string, body: string, stampIndex: number } | null}
 *   `body` 是戳之前的正文（含结尾换行），用于复算哈希
 */
export function parseBundleStamp(text) {
  const match = STAMP_PATTERN.exec(text)
  if (match === null) return null
  return {
    version: match[1],
    sha256: match[2],
    body: text.slice(0, match.index),
    stampIndex: match.index,
  }
}

/**
 * 确认 runtime 可用。
 *
 * 全部 I/O 与版本号都可通过参数注入，单元测试可以离线构造临时目录。
 *
 * @param {object} options
 * @param {string} options.packageRoot 插件包根目录
 * @param {AbortSignal} [options.signal] 插件卸载时中止
 * @param {(message: string) => void} [options.log] 进度日志
 * @param {(path: string) => boolean} [options.exists] 存在性判断
 * @param {(path: string) => number} [options.sizeOf] 文件大小
 * @param {(path: string) => string} [options.readText] 读取文本
 * @param {string} [options.nodeVersion] 当前 Node 版本，默认 process.versions.node
 * @returns {{ runtimePath: string, version: string, sha256: string }}
 * @throws {RuntimeBootstrapError} 文件缺失/为空、版本戳缺失、版本不一致、哈希不符、Node 过低
 */
export function ensureRuntime(options) {
  const {
    packageRoot,
    signal,
    log = () => {},
    exists = existsSync,
    sizeOf = path => statSync(path).size,
    readText = path => readFileSync(path, 'utf8'),
    nodeVersion = process.versions.node,
  } = options

  if (signal?.aborted) {
    throw new RuntimeBootstrapError('插件已卸载，取消 tmux MCP 运行时校验')
  }

  const runtimePath = join(packageRoot, RUNTIME_RELATIVE_PATH)

  if (!exists(runtimePath)) {
    throw new RuntimeBootstrapError(
      `找不到 MCP 运行时文件：${runtimePath}。请重新安装 ${PACKAGE_NAME}；发布包本应自带这个单文件。`,
    )
  }
  if (sizeOf(runtimePath) <= 0) {
    throw new RuntimeBootstrapError(`MCP 运行时文件为空：${runtimePath}。请重新安装 ${PACKAGE_NAME}。`)
  }

  const major = Number.parseInt(String(nodeVersion).split('.')[0], 10)
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    throw new RuntimeBootstrapError(
      `tmux MCP 需要 Node.js ${MIN_NODE_MAJOR}+，当前是 ${nodeVersion}。请升级 Node 后重开会话。`,
    )
  }

  const text = readText(runtimePath)
  const stamp = parseBundleStamp(text)
  if (stamp === null) {
    throw new RuntimeBootstrapError(
      `MCP 运行时文件缺少版本戳：${runtimePath}。请重新安装 ${PACKAGE_NAME}，或在本仓库执行 npm run bundle 后重新打包。`,
    )
  }

  const pkg = JSON.parse(readText(join(packageRoot, 'package.json')))
  // 插件版本与被打包的 MCP 版本不是同一个号：插件 0.1.1 可以携带 tmux-mcp 0.2.2。
  // 因此优先声明 tmuxMcpVersion；没有声明时退回插件自身 version（适用两者同号的场景）。
  const expectedVersion = typeof pkg.tmuxMcpVersion === 'string' && pkg.tmuxMcpVersion !== ''
    ? pkg.tmuxMcpVersion
    : pkg.version
  if (stamp.version !== expectedVersion) {
    throw new RuntimeBootstrapError(
      `MCP 运行时版本 ${stamp.version} 与插件声明的 tmuxMcpVersion ${expectedVersion} 不一致。请重新安装 ${PACKAGE_NAME}，不要手工替换 runtime 文件。`,
    )
  }

  const actual = createHash('sha256').update(stamp.body, 'utf8').digest('hex')
  if (actual !== stamp.sha256) {
    throw new RuntimeBootstrapError(
      `MCP 运行时文件校验失败（sha256 不一致）：${runtimePath}。文件可能损坏或换行符被改写，请重新安装。`,
    )
  }

  log(`运行时校验通过：version=${stamp.version} node=${nodeVersion}`)
  return { runtimePath, version: stamp.version, sha256: stamp.sha256 }
}