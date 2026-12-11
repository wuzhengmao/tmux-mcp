/**
 * lib/runtime.mjs 的校验分支测试（Claude Code 插件版）。
 *
 * 全部离线：测试自己构造临时包目录与合成 bundle，不依赖真实 npm 安装。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  MIN_NODE_MAJOR,
  RuntimeBootstrapError,
  ensureRuntime,
  parseBundleStamp,
} from '../lib/runtime.mjs'

/** 合成一份带版本戳的 bundle。 */
function makeBundle(version, body = 'console.log("tmux-mcp")\n') {
  const sha256 = createHash('sha256').update(body, 'utf8').digest('hex')
  return `${body}// tmux-mcp-bundle version=${version} sha256=${sha256}\n`
}

/**
 * 建一个临时包目录。
 *
 * @param {{ version?: string, tmuxMcpVersion?: string, bundle?: string | null, packageJson?: object }} [options]
 */
function makePackage(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cc-tmux-runtime-'))
  mkdirSync(join(root, 'runtime'), { recursive: true })

  const pkg = options.packageJson ?? {
    name: 'cc-tmux-mcp',
    version: options.version ?? '0.1.1',
    tmuxMcpVersion: options.tmuxMcpVersion ?? '0.2.2',
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8')

  if (options.bundle !== null) {
    writeFileSync(
      join(root, 'runtime', 'tmux-mcp-server.cjs'),
      options.bundle ?? makeBundle(pkg.tmuxMcpVersion ?? pkg.version),
      'utf8',
    )
  }

  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** 跑一次校验并返回错误，没有错误则返回 null。 */
function captureError(options) {
  try {
    ensureRuntime(options)
    return null
  } catch (error) {
    return error
  }
}

test('校验通过时返回 runtime 路径与版本', () => {
  const fixture = makePackage()
  try {
    const result = ensureRuntime({ packageRoot: fixture.root, nodeVersion: '24.0.0' })
    assert.equal(result.version, '0.2.2')
    assert.match(result.runtimePath, /runtime[\\/]tmux-mcp-server\.cjs$/)
    assert.match(result.sha256, /^[0-9a-f]{64}$/)
  } finally {
    fixture.cleanup()
  }
})

test('没有 tmuxMcpVersion 时退回插件自身 version', () => {
  const fixture = makePackage({
    packageJson: { name: 'x', version: '0.2.2' },
    bundle: makeBundle('0.2.2'),
  })
  try {
    assert.equal(ensureRuntime({ packageRoot: fixture.root, nodeVersion: '24.0.0' }).version, '0.2.2')
  } finally {
    fixture.cleanup()
  }
})

test('runtime 文件缺失', () => {
  const fixture = makePackage({ bundle: null })
  try {
    const error = captureError({ packageRoot: fixture.root })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, /找不到 MCP 运行时文件/)
  } finally {
    fixture.cleanup()
  }
})

test('runtime 文件为空', () => {
  const fixture = makePackage({ bundle: '' })
  try {
    const error = captureError({ packageRoot: fixture.root })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, /运行时文件为空/)
  } finally {
    fixture.cleanup()
  }
})

test('缺少版本戳', () => {
  const fixture = makePackage({ bundle: 'console.log("no stamp")\n' })
  try {
    const error = captureError({ packageRoot: fixture.root })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, /缺少版本戳/)
  } finally {
    fixture.cleanup()
  }
})

test('版本戳与声明的 tmuxMcpVersion 不一致', () => {
  const fixture = makePackage({
    tmuxMcpVersion: '0.2.0',
    bundle: makeBundle('0.2.2'),
  })
  try {
    const error = captureError({ packageRoot: fixture.root })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, /0\.2\.2.*0\.2\.0/)
  } finally {
    fixture.cleanup()
  }
})

test('正文被改动导致 sha256 不一致', () => {
  const body = 'console.log("original")\n'
  const bundle = makeBundle('0.2.2', body).replace('original', 'tampered')
  const fixture = makePackage({ bundle })
  try {
    const error = captureError({ packageRoot: fixture.root })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, /sha256 不一致/)
  } finally {
    fixture.cleanup()
  }
})

test('Node 主版本低于最低要求', () => {
  const fixture = makePackage()
  try {
    const error = captureError({ packageRoot: fixture.root, nodeVersion: `${MIN_NODE_MAJOR - 1}.0.0` })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, new RegExp(`Node\\.js ${MIN_NODE_MAJOR}\\+`))
  } finally {
    fixture.cleanup()
  }
})

test('已中止的 signal 直接拒绝', () => {
  const fixture = makePackage()
  const controller = new AbortController()
  controller.abort()
  try {
    const error = captureError({ packageRoot: fixture.root, signal: controller.signal })
    assert.ok(error instanceof RuntimeBootstrapError)
    assert.match(error.message, /已卸载/)
  } finally {
    fixture.cleanup()
  }
})

test('parseBundleStamp 解析版本、哈希与正文', () => {
  const text = makeBundle('0.2.2', 'body\n')
  const stamp = parseBundleStamp(text)
  assert.ok(stamp !== null)
  assert.equal(stamp.version, '0.2.2')
  assert.equal(stamp.body, 'body\n')
  assert.equal(
    stamp.sha256,
    createHash('sha256').update('body\n', 'utf8').digest('hex'),
  )
})

test('真实插件包的 runtime 能通过校验', () => {
  // pretest 已经执行 sync-runtime.mjs，包内 runtime 必然存在。
  const packageRoot = join(import.meta.dirname, '..')
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
  const result = ensureRuntime({ packageRoot, nodeVersion: '24.0.0' })
  assert.equal(result.version, pkg.tmuxMcpVersion)
})