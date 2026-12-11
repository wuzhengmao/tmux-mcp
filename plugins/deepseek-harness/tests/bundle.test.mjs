/**
 * 打包一致性测试：包内副本必须与仓库根的同名文件逐字节一致，
 * 且 bundle 版本戳、插件声明与包清单保持同步。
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

test('SKILL.md 与 POLICY.md 副本与仓库源文件逐字节一致', () => {
  syncIfMissing(['SKILL.md', 'POLICY.md'])
  assert.equal(
    sha256(join(PACKAGE_ROOT, 'SKILL.md')),
    sha256(join(REPO_ROOT, 'skills', 'tmux-remote-ops', 'SKILL.md')),
  )
  assert.equal(
    sha256(join(PACKAGE_ROOT, 'POLICY.md')),
    sha256(join(REPO_ROOT, 'skills', 'tmux-remote-ops', 'POLICY.md')),
  )
})

test('package.json 的文件清单覆盖全部运行所需', () => {
  const pkg = readJson(join(PACKAGE_ROOT, 'package.json'))
  assert.equal(pkg.name, 'dsh-tmux-mcp')
  assert.equal(pkg.version, '0.1.1')
  assert.equal(pkg.main, 'lib/index.js')
  assert.equal(pkg.type, 'module')
  for (const required of ['lib', 'runtime', 'scripts', 'SKILL.md', 'POLICY.md', 'LICENSE', 'cordis.patch.yml']) {
    assert.ok(pkg.files.includes(required), `files 缺少 ${required}`)
  }
  assert.ok(pkg.files.some(entry => entry.startsWith('locale')), 'files 缺少 locale')
  assert.ok(pkg.files.includes('icon.svg'), 'files 缺少 icon.svg')
  assert.equal(pkg.dsh.manifestVersion, 1)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/')
  assert.equal(pkg.repository.directory, 'plugins/deepseek-harness')
})

test('cordis.patch.yml 引用的名字与包名一致', () => {
  const pkg = readJson(join(PACKAGE_ROOT, 'package.json'))
  const patch = readFileSync(join(PACKAGE_ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /^-\s*insert:/m)
  assert.ok(patch.includes(`name: ${pkg.name}`), `patch 里的 name 必须是 ${pkg.name}`)
  assert.match(patch, /^\s*- id: tmux-mcp$/m)
})

test('入口只有具名导出，没有 export default', () => {
  const source = readFileSync(join(PACKAGE_ROOT, 'lib', 'index.js'), 'utf8')
  assert.ok(!/^\s*export\s+default\b/m.test(source), 'export default 会让 loader 丢掉 name/inject')
  assert.match(source, /export const name/)
  assert.match(source, /export const inject/)
  assert.match(source, /export function apply/)
})

test('locale 文件齐全且能解析', () => {
  for (const locale of ['zh', 'en']) {
    const meta = readJson(join(PACKAGE_ROOT, 'locale', `${locale}.json`)).meta
    assert.ok(meta.title.length > 0)
    assert.ok(meta.description.length > 0)
  }
})

test('README 与 LICENSE 存在（插件目录校验要求）', () => {
  assert.ok(existsSync(join(PACKAGE_ROOT, 'README.md')), '缺少 README.md')
  assert.ok(existsSync(join(PACKAGE_ROOT, 'LICENSE')), '缺少 LICENSE')
})