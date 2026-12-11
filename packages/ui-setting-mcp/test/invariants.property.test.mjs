import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { draftOf, entryOf } from '../src/draft.ts'
import { isMcpName } from '../src/model.ts'
import { hasSettingsOverride } from '../src/runtime.ts'

const draftArb = fc.record({
  args: fc.string(),
  command: fc.string(),
  cwd: fc.string(),
  enabled: fc.boolean(),
  env: fc.string(),
  headers: fc.string(),
  name: fc.oneof(fc.string(), fc.constantFrom('server_1', '../oops', '', 'a'.repeat(33))),
  transport: fc.constantFrom('stdio', 'streamable-http'),
  url: fc.string(),
})

const entryArb = fc.record({
  args: fc.array(fc.string()),
  command: fc.string(),
  cwd: fc.string(),
  enabled: fc.option(fc.boolean(), { nil: undefined }),
  env: fc.dictionary(fc.string(), fc.string()),
  headers: fc.dictionary(fc.string(), fc.string()),
  transport: fc.constantFrom('stdio', 'streamable-http'),
  url: fc.string(),
})

await test('임의의 초안 입력에서도 entryOf는 던지지 않는다', () => {
  fc.assert(
    fc.property(draftArb, (draft) => {
      entryOf(draft)
    }),
    { numRuns: 200 }
  )
})

await test('이름 규칙을 통과하지 못한 초안은 항상 거부한다', () => {
  fc.assert(
    fc.property(
      draftArb.filter((draft) => !isMcpName(draft.name)),
      (draft) => {
        assert.equal(entryOf(draft), undefined)
      }
    ),
    { numRuns: 100 }
  )
})

await test('허용 문자만으로 만든 이름은 항상 받아들이고 다른 문자를 넣으면 거부한다', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[A-Za-z0-9_-]{1,32}$/u),
      fc.constantFrom('/', '.', ' ', '\u0000', '한'),
      (name, extra) => {
        assert.equal(isMcpName(name), true)
        assert.equal(isMcpName(name + extra), false)
      }
    ),
    { numRuns: 100 }
  )
})

await test('만들어진 항목은 한 가지 연결 방식의 필드만 채운다', () => {
  fc.assert(
    fc.property(draftArb, (draft) => {
      const entry = entryOf(draft)
      if (entry === undefined) return
      if (entry.transport === 'stdio') {
        assert.equal(entry.url, '')
        assert.deepEqual(entry.headers, {})
        assert.ok(entry.command.length > 0)
      } else {
        assert.equal(entry.command, '')
        assert.equal(entry.cwd, '')
        assert.deepEqual(entry.args, [])
        assert.deepEqual(entry.env, {})
        assert.match(entry.url, /^https?:\/\//u)
      }
    }),
    { numRuns: 200 }
  )
})

await test('draftOf와 entryOf를 두 번 왕복해도 결과가 고정된다', () => {
  fc.assert(
    fc.property(entryArb, (entry) => {
      const first = entryOf(draftOf('srv', entry), entry)
      if (first === undefined) return
      const second = entryOf(draftOf('srv', first), first)
      assert.deepEqual(second, first)
    }),
    { numRuns: 200 }
  )
})

await test('초안의 사용 여부는 항목이 명시적으로 false일 때만 꺼진다', () => {
  fc.assert(
    fc.property(fc.option(fc.boolean(), { nil: undefined }), (enabled) => {
      const entry = enabled === undefined ? { transport: 'stdio' } : { transport: 'stdio', enabled }
      assert.equal(draftOf('srv', entry).enabled, enabled !== false)
    })
  )
})

await test('hasSettingsOverride는 임의 입력에서도 던지지 않고 경로가 모두 존재할 때만 참이다', () => {
  fc.assert(
    fc.property(fc.anything(), fc.array(fc.string(), { maxLength: 4 }), (input, keys) => {
      const result = hasSettingsOverride(input, keys)
      let value = input
      let expected = true
      for (const key of keys) {
        if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) {
          expected = false
          break
        }
        value = value[key]
      }
      assert.equal(result, expected)
    }),
    { numRuns: 150 }
  )
})
