import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { validSettings } from '../src/protocol.ts'

const prefixArb = fc.oneof(
  fc.constant(''),
  fc
    .tuple(fc.constantFrom('a', 'Z', '0', '_'), fc.stringMatching(/^[A-Za-z0-9_-]{0,40}$/u))
    .map(([head, tail]) => head + tail)
)

const safeSegmentArb = fc.stringMatching(/^[A-Za-z0-9_ 가-힣-]{1,20}$/u)

// validSettings rejects whitespace-only directories, so the "valid" generator must not produce them.
const directoryArb = fc
  .array(safeSegmentArb, { minLength: 1, maxLength: 5 })
  .map((parts) => parts.join('/'))
  .filter((directory) => directory.trim().length > 0)

const worktreeArb = fc.record({
  cleanupOnArchive: fc.boolean(),
  directory: directoryArb,
  prefix: prefixArb,
})

const panelArb = fc.record({ prefix: prefixArb })

await test('임의의 값과 종류 입력에서도 validSettings는 던지지 않는다', () => {
  fc.assert(
    fc.property(fc.anything(), fc.constantFrom(undefined, 'worktree', 'panel'), (value, kind) => {
      validSettings(value, kind)
    }),
    { numRuns: 200 }
  )
})

await test('종류를 생략한 판정은 두 종류 판정의 합집합과 같다', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      assert.equal(validSettings(value), validSettings(value, 'worktree') || validSettings(value, 'panel'))
    }),
    { numRuns: 200 }
  )
})

await test('규칙을 지킨 워크트리와 패널 설정은 받아들인다', () => {
  fc.assert(
    fc.property(worktreeArb, panelArb, (worktree, panel) => {
      assert.equal(validSettings(worktree, 'worktree'), true)
      assert.equal(validSettings(worktree), true)
      assert.equal(validSettings(panel, 'panel'), true)
      assert.equal(validSettings(panel), true)
    }),
    { numRuns: 100 }
  )
})

await test('받아들인 설정은 안전한 상대 디렉터리와 키 집합만 담는다', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      if (!validSettings(value)) return
      const keys = Object.keys(value).sort()
      if (Object.hasOwn(value, 'directory')) {
        assert.deepEqual(keys, ['cleanupOnArchive', 'directory', 'prefix'])
        assert.equal(typeof value.cleanupOnArchive, 'boolean')
        const directory = value.directory
        assert.equal(typeof directory, 'string')
        assert.ok(directory.length <= 4096)
        assert.ok(directory.trim().length > 0)
        // oxlint-disable-next-line no-control-regex -- 계약이 제어 문자를 금지하는지 확인한다.
        assert.doesNotMatch(directory, /[\\:\x00-\x1f\x7f]/u)
        for (const part of directory.split('/')) {
          assert.ok(part.length > 0)
          assert.ok(part !== '.' && part !== '..')
        }
      } else {
        assert.deepEqual(keys, ['prefix'])
      }
      assert.match(value.prefix, /^(?:[A-Za-z0-9_][A-Za-z0-9_-]{0,99})?$/u)
    }),
    { numRuns: 200 }
  )
})

await test('받아들인 설정은 JSON 왕복 뒤에도 같은 종류로 받아들인다', () => {
  fc.assert(
    fc.property(fc.anything(), fc.constantFrom(undefined, 'worktree', 'panel'), (value, kind) => {
      if (!validSettings(value, kind)) return
      const restored = JSON.parse(JSON.stringify(value))
      assert.equal(validSettings(restored, kind), true)
    }),
    { numRuns: 200 }
  )
})

await test('경로에 위험한 조각이나 문자가 있으면 항상 거부한다', () => {
  const badPiece = fc.constantFrom('', '.', '..', 'a//b', '/a', 'a/', 'a\\\\b', 'a:b', 'a\u0000b', 'a\nb')
  fc.assert(
    fc.property(badPiece, prefixArb, (directory, prefix) => {
      assert.equal(validSettings({ cleanupOnArchive: false, directory, prefix }, 'worktree'), false)
    }),
    { numRuns: 100 }
  )
})

await test('접두사 규칙을 어긴 값은 항상 거부한다', () => {
  const badPrefix = fc.oneof(
    fc.constantFrom('-a', '.a', 'a.b', 'a b', 'a/b', '한'),
    fc.string({ minLength: 101, maxLength: 120 }).map((tail) => `a${tail}`)
  )
  fc.assert(
    fc.property(badPrefix, (prefix) => {
      assert.equal(validSettings({ prefix }, 'panel'), false)
      assert.equal(validSettings({ cleanupOnArchive: false, directory: 'a', prefix }, 'worktree'), false)
    }),
    { numRuns: 100 }
  )
})
