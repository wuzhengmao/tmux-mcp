/**
 * parseCommandOutput 的单元测试。
 *
 * 这个函数是「get-command-result 丢首行」回归的核心：任何多行输出都必须
 * 原样保留，包括第一行。测试内容尽量还原真实 capture-pane 的样子：
 * 面板里同时包含 shell 回显的整条命令、开始标记行、输出正文、结束标记行。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseCommandOutput } from '../build/output.js'

const OPTIONS = { startMarker: 'TMUX_MCP_START', endMarkerPrefix: 'TMUX_MCP_DONE_' }

/** 拼出真实面板内容：回显命令 + 标记 + 正文 + 标记 + 新提示符。 */
function paneWith(outputLines, exitCode = 0) {
  return [
    '$ echo "TMUX_MCP_START"; run-something; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START',
    ...outputLines,
    `TMUX_MCP_DONE_${exitCode}`,
    '$ ',
  ].join('\n')
}

test('多行输出不丢第一行', () => {
  const parsed = parseCommandOutput(paneWith(['alpha', 'beta', 'gamma']), OPTIONS)
  assert.deepEqual(parsed, { output: 'alpha\nbeta\ngamma', exitCode: 0 })
})

test('单行输出完整保留', () => {
  const parsed = parseCommandOutput(paneWith(['only-one-line']), OPTIONS)
  assert.deepEqual(parsed, { output: 'only-one-line', exitCode: 0 })
})

test('空输出返回空字符串', () => {
  const parsed = parseCommandOutput(paneWith([]), OPTIONS)
  assert.deepEqual(parsed, { output: '', exitCode: 0 })
})

test('非 0 退出码原样提取', () => {
  const parsed = parseCommandOutput(paneWith(['boom'], 2), OPTIONS)
  assert.deepEqual(parsed, { output: 'boom', exitCode: 2 })
})

test('CRLF 面板内容同样正确裁剪', () => {
  const content = [
    '$ echo "TMUX_MCP_START"; printf \'alpha\\nbeta\\n\'; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START',
    'alpha',
    'beta',
    'TMUX_MCP_DONE_7',
    '$ ',
  ].join('\r\n')
  const parsed = parseCommandOutput(content, OPTIONS)
  assert.deepEqual(parsed, { output: 'alpha\nbeta', exitCode: 7 })
})

test('缺少开始标记返回 null', () => {
  const content = ['alpha', 'beta', 'TMUX_MCP_DONE_0'].join('\n')
  assert.equal(parseCommandOutput(content, OPTIONS), null)
})

test('缺少结束标记返回 null', () => {
  const content = ['TMUX_MCP_START', 'alpha', 'beta'].join('\n')
  assert.equal(parseCommandOutput(content, OPTIONS), null)
})

test('结束标记出现在开始标记之前返回 null', () => {
  const content = [
    'TMUX_MCP_DONE_0',
    'some old output',
    'TMUX_MCP_START',
    'never finished',
  ].join('\n')
  assert.equal(parseCommandOutput(content, OPTIONS), null)
})

test('同一 pane 的旧命令标记留在 scrollback 时只解析最后一条', () => {
  const content = [
    'previous output',
    'TMUX_MCP_START',
    'old alpha',
    'old beta',
    'TMUX_MCP_DONE_0',
    '$ echo "TMUX_MCP_START"; run-something; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START',
    'new first',
    'new second',
    'TMUX_MCP_DONE_3',
    '$ ',
  ].join('\n')

  assert.deepEqual(parseCommandOutput(content, OPTIONS), {
    output: 'new first\nnew second',
    exitCode: 3,
  })
})

test('正文里的类似标记文本不会被当成边界', () => {
  const content = [
    '$ echo "TMUX_MCP_START"; cat notes.txt; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START',
    'line before similar markers',
    'this line mentions TMUX_MCP_STARTING and TMUX_MCP_DONE_9 inline',
    'TMUX_MCP_DONE_9_INLINE is not an exact end marker',
    'line after similar markers',
    'TMUX_MCP_DONE_0',
    '$ ',
  ].join('\n')

  const parsed = parseCommandOutput(content, OPTIONS)
  assert.deepEqual(parsed, {
    exitCode: 0,
    output: [
      'line before similar markers',
      'this line mentions TMUX_MCP_STARTING and TMUX_MCP_DONE_9 inline',
      'TMUX_MCP_DONE_9_INLINE is not an exact end marker',
      'line after similar markers',
    ].join('\n'),
  })
})

test('正文末尾的空行被去掉，正文开头的空行保留', () => {
  const content = [
    'TMUX_MCP_START',
    '',
    'payload',
    '',
    '',
    'TMUX_MCP_DONE_0',
  ].join('\n')
  assert.deepEqual(parseCommandOutput(content, OPTIONS), {
    output: '\npayload',
    exitCode: 0,
  })
})

test('每条命令的唯一开始标记避免误读上一条命令的结果', () => {
  const oldStart = 'TMUX_MCP_START_aaaaaaaaaaaa'
  const newStart = 'TMUX_MCP_START_bbbbbbbbbbbb'
  const beforeNewCommand = [
    '$ echo "TMUX_MCP_START_aaaaaaaaaaaa"; printf first; echo "TMUX_MCP_DONE_$?"',
    oldStart,
    'first',
    'TMUX_MCP_DONE_0',
    '$ echo "TMUX_MCP_START_bbbbbbbbbbbb"; sleep 2; printf second; echo "TMUX_MCP_DONE_$?"',
  ].join('\n')

  // 新命令还没打印自己的开始标记：即使面板里已经有上一条的 DONE，也必须返回 null。
  assert.equal(
    parseCommandOutput(beforeNewCommand, { startMarker: newStart, endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    null,
  )

  const afterNewCommand = `${beforeNewCommand}\n${[newStart, 'second', 'TMUX_MCP_DONE_0'].join('\n')}`
  assert.deepEqual(
    parseCommandOutput(afterNewCommand, { startMarker: newStart, endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    { output: 'second', exitCode: 0 },
  )
})

test('同一 pane 里后续命令的标记不会污染前面命令的结果', () => {
  const content = [
    '$ echo "TMUX_MCP_START_aaa"; printf "alpha\\nbeta\\n"; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START_aaa',
    'alpha',
    'beta',
    'TMUX_MCP_DONE_0',
    '$ echo "TMUX_MCP_START_bbb"; printf "second\\n"; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START_bbb',
    'second',
    'TMUX_MCP_DONE_0',
  ].join('\n')

  assert.deepEqual(
    parseCommandOutput(content, { startMarker: 'TMUX_MCP_START_aaa', endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    { output: 'alpha\nbeta', exitCode: 0 },
  )
  // 后一条命令自己的结果仍然正确。
  assert.deepEqual(
    parseCommandOutput(content, { startMarker: 'TMUX_MCP_START_bbb', endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    { output: 'second', exitCode: 0 },
  )
})

test('旧命令仍 pending 时新命令的结束标记不会被旧命令认领', () => {
  const content = [
    '$ echo "TMUX_MCP_START_aaa"; sleep 10; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START_aaa',
    'partial alpha',
    '$ echo "TMUX_MCP_START_bbb"; printf "second\\n"; echo "TMUX_MCP_DONE_$?"',
    'TMUX_MCP_START_bbb',
    'second',
    'TMUX_MCP_DONE_0',
  ].join('\n')

  // 旧命令没有自己的结束标记，不能把新命令的 DONE_0 / second 算到自己头上。
  assert.equal(
    parseCommandOutput(content, { startMarker: 'TMUX_MCP_START_aaa', endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    null,
  )
  assert.deepEqual(
    parseCommandOutput(content, { startMarker: 'TMUX_MCP_START_bbb', endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    { output: 'second', exitCode: 0 },
  )
})

test('只有开始标记、没有结束标记时返回 null', () => {
  const content = ['TMUX_MCP_START_aaa', 'alpha', 'beta'].join('\n')
  assert.equal(
    parseCommandOutput(content, { startMarker: 'TMUX_MCP_START_aaa', endMarkerPrefix: 'TMUX_MCP_DONE_' }),
    null,
  )
})

test('标记选项为空时返回 null', () => {
  assert.equal(parseCommandOutput('anything', { startMarker: '', endMarkerPrefix: 'TMUX_MCP_DONE_' }), null)
  assert.equal(parseCommandOutput('anything', { startMarker: 'TMUX_MCP_START', endMarkerPrefix: '' }), null)
})