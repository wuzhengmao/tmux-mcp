#!/usr/bin/env node
/**
 * 把 MCP server 打成单文件 CJS：`runtime/tmux-mcp-server.cjs`。
 *
 * 为什么需要它：DSH / Claude Code 插件不能假设用户机器上有全局 tmux-mcp，
 * 也不能在首次启动时联网装依赖。esbuild 把 SDK、zod、uuid 与业务代码全部
 * 内联进一个文件，插件只用 `node <这个文件>` 就能启动，离线可用。
 *
 * 版本戳写在文件最后一行：
 *   // tmux-mcp-bundle version=<package.json version> sha256=<正文哈希>
 * 插件侧的 lib/runtime.mjs 会校验版本与哈希，防止 runtime 与包版本分叉。
 * 哈希只覆盖戳之前的正文，所以复制文件不会破坏校验。
 *
 * 注意：src/index.ts 顶部已经有 `#!/usr/bin/env node`，esbuild 会原样保留，
 * 这里**不能**再加 banner，否则会出现双 shebang。
 *
 * @module tmux-mcp/scripts/bundle
 */

import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = join(REPO_ROOT, 'src', 'index.ts')
const OUTFILE = join(REPO_ROOT, 'runtime', 'tmux-mcp-server.cjs')

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
const expectedStamp = `// tmux-mcp-bundle version=${pkg.version} sha256=`

mkdirSync(dirname(OUTFILE), { recursive: true })

const result = await build({
  entryPoints: [ENTRY],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  minify: true,
  sourcemap: false,
  // 写盘由本脚本完成：先算哈希，再追加版本戳。
  write: false,
  logLevel: 'silent',
})

if (result.outputFiles.length !== 1) {
  throw new Error(`esbuild 预期产出 1 个文件，实际 ${result.outputFiles.length} 个`)
}

let code = result.outputFiles[0].text
if (!code.startsWith('#!/usr/bin/env node')) {
  throw new Error('打包结果缺少 shebang；不要额外加 banner，先检查 src/index.ts 顶部')
}
if (!code.endsWith('\n')) code += '\n'

const sha256 = createHash('sha256').update(code, 'utf8').digest('hex')
const stamp = `${expectedStamp}${sha256}\n`

writeFileSync(OUTFILE, code + stamp, 'utf8')

const bytes = Buffer.byteLength(code) + Buffer.byteLength(stamp)
console.log(`✓ runtime/tmux-mcp-server.cjs version=${pkg.version} sha256=${sha256} bytes=${bytes}`)