/**
 * 运行前缀解析测试：保证 --via / --tmux-bin / 平台自动判断的优先级稳定，
 * 且不会在 Windows 上误用本机（非 WSL）的 tmux。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { getTmuxPrefix, resolveTmuxPrefix, setTmuxPrefix } from '../build/tmux.js'

test('Linux/macOS 的 auto 使用本机 tmux', () => {
  assert.deepEqual(resolveTmuxPrefix({ platform: 'linux' }), ['tmux'])
  assert.deepEqual(resolveTmuxPrefix({ platform: 'darwin' }), ['tmux'])
})

test('Windows 的 auto 使用 wsl tmux', () => {
  assert.deepEqual(resolveTmuxPrefix({ platform: 'win32' }), ['wsl', 'tmux'])
})

test('--via 显式指定优先于平台自动判断', () => {
  assert.deepEqual(resolveTmuxPrefix({ via: 'wsl', platform: 'linux' }), ['wsl', 'tmux'])
  assert.deepEqual(resolveTmuxPrefix({ via: 'native', platform: 'win32' }), ['tmux'])
  assert.deepEqual(resolveTmuxPrefix({ via: 'auto', platform: 'linux' }), ['tmux'])
})

test('--tmux-bin 优先于 --via，并直接作为可执行文件', () => {
  assert.deepEqual(
    resolveTmuxPrefix({ via: 'wsl', tmuxBin: '/opt/tmux/bin/tmux', platform: 'win32' }),
    ['/opt/tmux/bin/tmux'],
  )
})

test('空字符串按未设置处理', () => {
  assert.deepEqual(resolveTmuxPrefix({ via: '', tmuxBin: '', platform: 'win32' }), ['wsl', 'tmux'])
})

test('非法的 --via 抛错并说明可选值', () => {
  assert.throws(
    () => resolveTmuxPrefix({ via: 'docker' }),
    /不支持的 --via 取值：docker/,
  )
})

test('setTmuxPrefix 拒绝空前缀，并保存副本', () => {
  assert.throws(() => setTmuxPrefix([]), /不能为空/)
  assert.throws(() => setTmuxPrefix(['']), /不能为空/)

  setTmuxPrefix(['wsl', 'tmux'])
  const snapshot = getTmuxPrefix()
  assert.deepEqual(snapshot, ['wsl', 'tmux'])

  snapshot.push('mutated')
  assert.deepEqual(getTmuxPrefix(), ['wsl', 'tmux'], 'getTmuxPrefix 必须返回副本')

  setTmuxPrefix(['tmux'])
})