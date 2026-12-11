/**
 * 打包一致性测试：插件清单、MCP 配置、副本与仓库根源文件必须一致。
 * runtime / skills 副本缺失时先自动同步，再校验一致性。
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { parseBundleStamp } from '../lib/runtime.mjs'

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = join(PACKAGE_ROOT, '..', '..')

/** @param {string} path */
function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** @param {string} path */
function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/** 缺副本时自动同步一次。 */
function syncIfMissing(targets) {
  if (targets.some(target => !existsSync(join(PACKAGE_ROOT, target)))) {
    const result = spawnSync(
      process.execPath,
      [join(PACKAGE_ROOT, 'scripts', 'sync-runtime.mjs')],
      { stdio: 'inherit' },
    )
    assert.equal(result.status, 0, '副本缺失，且自动执行 sync-runtime.mjs 失败')
  }
}

test('runtime 副本与仓库根文件逐字节一致', () => {
  syncIfMissing(['runtime/tmux-mcp-server.cjs'])
  assert.equal(
    sha256(join(PACKAGE_ROOT, 'runtime', 'tmux-mcp-server.cjs')),
    sha256(join(REPO_ROOT, 'runtime', 'tmux-mcp-server.cjs')),
    'runtime/tmux-mcp-server.cjs 与仓库根不一致，请运行 npm run sync',
  )
})

test('runtime 版本戳与根 package.json、插件 tmuxMcpVersion 一致', () => {
  const rootPkg = readJson(join(REPO_ROOT, 'package.json'))
  const pluginPkg = readJson(join(PACKAGE_ROOT, 'package.json'))
  const text = readFileSync(join(PACKAGE_ROOT, 'runtime', 'tmux-mcp-server.cjs'), 'utf8')
  const stamp = parseBundleStamp(text)

  assert.ok(stamp !== null, 'runtime 缺少版本戳')
  assert.equal(stamp.version, rootPkg.version, '戳里的版本必须是根 package.json 的 MCP 版本')
  assert.equal(stamp.version, pluginPkg.tmuxMcpVersion, '插件 tmuxMcpVersion 必须与 runtime 同步')
  assert.equal(
    stamp.sha256,
    createHash('sha256').update(stamp.body, 'utf8').digest('hex'),
    '版本戳里的 sha256 与正文不符',
  )
})

test('skill 与 policy 副本与仓库 skills/ 源文件逐字节一致', () => {
  syncIfMissing(['skills/tmux-remote-ops/SKILL.md', 'POLICY.md'])
  assert.equal(
    sha256(join(PACKAGE_ROOT, 'skills', 'tmux-remote-ops', 'SKILL.md')),
    sha256(join(REPO_ROOT, 'skills', 'tmux-remote-ops', 'SKILL.md')),
  )
  assert.equal(
    sha256(join(PACKAGE_ROOT, 'POLICY.md')),
    sha256(join(REPO_ROOT, 'skills', 'tmux-remote-ops', 'POLICY.md')),
  )
})

test('plugin.json 声明与目录结构一致', () => {
  const manifest = readJson(join(PACKAGE_ROOT, '.claude-plugin', 'plugin.json'))
  assert.equal(manifest.name, 'tmux-mcp')
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  assert.ok(manifest.description.length > 0)
  assert.ok(manifest.license, '目录校验要求 LICENSE 文件或 license 字段')
  assert.ok(manifest.skills.includes('./'), 'skills 需要包含 ./ 才会扫描 skills/ 目录')
})

test('plugin.json 与 package.json 版本一致', () => {
  const manifest = readJson(join(PACKAGE_ROOT, '.claude-plugin', 'plugin.json'))
  const pkg = readJson(join(PACKAGE_ROOT, 'package.json'))
  assert.equal(manifest.version, pkg.version)
})

test('.mcp.json 指向插件内的启动器，且不硬编码绝对路径', () => {
  const config = readJson(join(PACKAGE_ROOT, '.mcp.json'))
  const server = config.mcpServers.tmux
  assert.equal(server.type, 'stdio')
  assert.equal(server.command, 'node')
  assert.deepEqual(server.args, ['${CLAUDE_PLUGIN_ROOT}/scripts/launch.mjs'])
  assert.equal(server.env.TMUX_MCP_CLIENT, 'cc')
  assert.ok(!JSON.stringify(server).includes('/home/'), 'MCP 配置不能写死本机路径')
  assert.ok(!JSON.stringify(server).includes('D:\\'), 'MCP 配置不能写死本机路径')
})

test('SessionStart 钩子调用 launch.mjs --check', () => {
  const hooks = readJson(join(PACKAGE_ROOT, 'hooks', 'hooks.json'))
  const commands = hooks.hooks.SessionStart.flatMap(group => group.hooks.map(hook => hook.command))
  assert.ok(commands.some(command => command.includes('scripts/launch.mjs') && command.includes('--check')))
})

test('package.json 是可通过 npm 发布的插件包', () => {
  const pkg = readJson(join(PACKAGE_ROOT, 'package.json'))
  assert.equal(pkg.name, 'cc-tmux-mcp')
  assert.equal(pkg.version, '0.1.1')
  assert.equal(pkg.private, undefined, 'private 会阻止 npm publish')
  for (const required of ['.claude-plugin', '.mcp.json', 'hooks', 'skills', 'lib', 'scripts', 'runtime', 'POLICY.md']) {
    assert.ok(pkg.files.includes(required), `files 缺少 ${required}`)
  }
  assert.equal(pkg.repository.directory, 'plugins/claude-code')
  assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/')
})

test('marketplace 从 npm 安装，包名与版本和 package.json 一致', () => {
  const pkg = readJson(join(PACKAGE_ROOT, 'package.json'))
  const marketplace = readJson(join(REPO_ROOT, '.claude-plugin', 'marketplace.json'))
  const entry = marketplace.plugins.find(plugin => plugin.name === 'tmux-mcp')
  assert.ok(entry, 'marketplace 里没有 tmux-mcp 条目')
  assert.deepEqual(entry.source, {
    source: 'npm',
    package: pkg.name,
    version: pkg.version,
  })
  assert.equal(entry.version, pkg.version, 'marketplace 版本必须与 package.json 同步')
})

test('README 与 LICENSE 存在（插件目录校验要求）', () => {
  assert.ok(existsSync(join(PACKAGE_ROOT, 'README.md')), '缺少 README.md')
  assert.ok(existsSync(join(PACKAGE_ROOT, 'LICENSE')), '缺少 LICENSE')
})