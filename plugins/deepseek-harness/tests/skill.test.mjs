/**
 * SKILL.md 解析测试：frontmatter 是技能名与描述的唯一真相。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { parseSkillMarkdown } from '../lib/skill.mjs'

test('解析 name、description 与正文', () => {
  const parsed = parseSkillMarkdown([
    '---',
    'name: tmux-remote-ops',
    'description: "用 tmux 承载长任务"',
    '---',
    '',
    '# 正文',
    '',
    '内容',
  ].join('\n'))

  assert.equal(parsed.name, 'tmux-remote-ops')
  assert.equal(parsed.description, '用 tmux 承载长任务')
  assert.match(parsed.content, /^# 正文/)
})

test('CRLF frontmatter 同样可解析', () => {
  const parsed = parseSkillMarkdown('---\r\nname: a\r\ndescription: b\r\n---\r\nbody\r\n')
  assert.deepEqual(parsed, { name: 'a', description: 'b', content: 'body' })
})

test('缺少 frontmatter 抛错', () => {
  assert.throws(() => parseSkillMarkdown('# only body'), /缺少 YAML frontmatter/)
})

test('缺少 name 或 description 抛错', () => {
  assert.throws(() => parseSkillMarkdown('---\ndescription: x\n---\nbody'), /缺少 name/)
  assert.throws(() => parseSkillMarkdown('---\nname: x\n---\nbody'), /缺少 description/)
})

test('只有 frontmatter 没有正文抛错', () => {
  assert.throws(() => parseSkillMarkdown('---\nname: x\ndescription: y\n---\n'), /没有正文/)
})