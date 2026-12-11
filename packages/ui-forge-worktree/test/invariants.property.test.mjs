import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import test from 'node:test'

import fc from 'fast-check'

import { eligibilityProjection } from '../src/eligibility.ts'
import { applySessionGuard, canEnter, sessionGuardProjection } from '../src/session-guard.ts'
import { capWorktrees, parseWorktreeList } from '../src/worktree-list.ts'

const LANGUAGES = ['en', 'ko', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']

await test('모든 로케일은 같은 UI 키와 비어 있지 않은 문구를 제공한다', async () => {
  const locales = await Promise.all(
    LANGUAGES.map(async (language) =>
      JSON.parse(await readFile(new URL(`../locale/${language}.json`, import.meta.url), 'utf8'))
    )
  )
  const keys = Object.keys(locales[0].ui).sort()
  for (const locale of locales) {
    assert.deepEqual(Object.keys(locale.ui).sort(), keys)
    for (const [key, value] of Object.entries(locale.ui)) {
      assert.equal(typeof value, 'string', key)
      assert.ok(value.trim().length > 0, key)
    }
  }
})

const noNul = (value) => value.replaceAll('\0', '')
const porcelainFieldArb = fc.oneof(
  fc.string().map((value) => `head ${noNul(value)}`),
  fc.string().map((value) => `branch ${noNul(value)}`),
  fc.constant('detached'),
  fc.constant('bare'),
  fc.constant('prunable'),
  fc.string().map((value) => `prunable ${noNul(value)}`),
  fc.string().map((value) => `locked ${noNul(value)}`)
)
const porcelainEntryArb = fc.record({
  path: fc.string().map(noNul),
  fields: fc.array(porcelainFieldArb, { maxLength: 4 }),
})

const expectedWorktrees = (entries) =>
  entries
    .map(({ path, fields }) => {
      let branch = null
      let excluded = false
      for (const field of fields) {
        if (field.startsWith('branch ')) {
          const value = field.slice('branch '.length)
          branch = value.startsWith('refs/heads/') ? value.slice('refs/heads/'.length) : value
        } else if (field === 'detached') branch = null
        else if (field === 'bare' || field === 'prunable' || field.startsWith('prunable ')) excluded = true
      }
      return { branch, excluded, path }
    })
    .filter((entry) => isAbsolute(entry.path) && !entry.excluded)
    .map(({ path, branch }) => ({ path, branch }))

const porcelainOf = (entries) =>
  entries.map(({ path, fields }) => `worktree ${path}\0${fields.map((field) => `${field}\0`).join('')}`).join('')

await test('NUL porcelain 파서는 절대 경로 항목만 옮기고 마지막 구분자에 결과가 바뀌지 않는다', () => {
  fc.assert(
    fc.property(fc.array(porcelainEntryArb, { maxLength: 6 }), (entries) => {
      const output = porcelainOf(entries)
      assert.deepEqual(parseWorktreeList(output), expectedWorktrees(entries))
      assert.deepEqual(parseWorktreeList(`${output}\0`), parseWorktreeList(output))
      for (const entry of parseWorktreeList(output)) {
        assert.ok(isAbsolute(entry.path))
        if (entry.branch !== null) assert.ok(!entry.branch.startsWith('refs/heads/'))
      }
    }),
    { numRuns: 200 }
  )
})

await test('목록 상한은 길이를 지키고 현재 항목을 잃지 않으며 나머지 순서를 보존한다', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.nat(), { maxLength: 80 }),
      fc.nat({ max: 60 }),
      fc.nat({ max: 80 }),
      (entries, limit, pick) => {
        const current = entries.length === 0 ? undefined : entries[pick % entries.length]
        const result = capWorktrees(entries, current, limit)
        assert.equal(result.length, Math.min(limit, entries.length))
        assert.ok(result.every((entry) => entries.includes(entry)))
        assert.equal(new Set(result).size, result.length)
        if (limit === 0) {
          assert.deepEqual(result, [])
        } else if (current !== undefined && !entries.slice(0, limit).includes(current)) {
          assert.deepEqual(result.slice(0, -1), entries.slice(0, limit - 1))
          assert.equal(result.at(-1), current)
        } else {
          assert.deepEqual(result, entries.slice(0, limit))
          if (current !== undefined) assert.ok(result.includes(current))
        }
      }
    ),
    { numRuns: 200 }
  )
})

const guardEventArb = fc.oneof(
  fc.record({ type: fc.constantFrom('turn/start', 'step/start'), data: fc.anything() }),
  fc.record({
    type: fc.constantFrom('plugin:worktree/created', 'plugin:client-ui-forge/worktree'),
    data: fc.anything(),
  }),
  fc.record({ type: fc.string(), data: fc.anything() })
)

await test('세션 가드는 시작·생성 표시를 지운 적이 없고 진입은 세 표시가 모두 꺼졌을 때만 허용한다', () => {
  fc.assert(
    fc.property(fc.array(guardEventArb, { maxLength: 20 }), (events) => {
      let state = sessionGuardProjection.init()
      for (const event of events) {
        const next = applySessionGuard(state, event)
        if (state.started) assert.equal(next.started, true)
        if (state.created) assert.equal(next.created, true)
        if (state.requested && !next.requested) {
          assert.equal(event.type, 'plugin:client-ui-forge/worktree')
          assert.deepEqual(event.data, { action: 'cancel' })
        }
        assert.equal(canEnter(next), !next.started && !next.requested && !next.created)
        state = next
      }
      assert.doesNotThrow(() => sessionGuardProjection.stateSchema.parse(state))
    }),
    { numRuns: 200 }
  )
})

await test('세션 가드는 잘못된 취소 기록을 요청 해제로 받아들이지 않는다', () => {
  const fold = (events) => events.reduce(applySessionGuard, sessionGuardProjection.init())
  fc.assert(
    fc.property(fc.oneof(fc.anything(), fc.record({ action: fc.string(), extra: fc.anything() })), (data) => {
      const invalid = fold([
        { type: 'plugin:client-ui-forge/worktree', data: { action: 'request' } },
        { type: 'plugin:client-ui-forge/worktree', data },
      ])
      if (
        data !== null &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        Object.keys(data).length === 1 &&
        data.action === 'cancel'
      ) {
        assert.equal(invalid.requested, false)
      } else {
        assert.equal(invalid.requested, true)
      }
    }),
    { numRuns: 200 }
  )
})

const eligibilityEventArb = fc
  .oneof(
    fc.record({ type: fc.constantFrom('turn/start', 'step/start'), data: fc.anything() }),
    fc.record({
      type: fc.constantFrom('plugin:client-ui-forge/worktree', 'plugin:worktree/created'),
      data: fc.anything(),
    }),
    fc.record({ type: fc.string(), data: fc.anything() })
  )
  .map((event) => ({ ...event, ignorable: true, seq: 0, time: 0 }))

await test('체크아웃 적격성 투영은 한 번 참이 되면 되돌아가지 않고 해당 기록에서만 참이 된다', () => {
  const touches = (event) =>
    ['turn/start', 'step/start', 'plugin:client-ui-forge/worktree', 'plugin:worktree/created'].includes(event.type)
  fc.assert(
    fc.property(fc.array(eligibilityEventArb, { maxLength: 20 }), (events) => {
      let state = eligibilityProjection.init()
      events.forEach((event, index) => {
        const next = eligibilityProjection.apply(state, event)
        if (state) assert.equal(next, true)
        assert.equal(next, events.slice(0, index + 1).some(touches))
        assert.equal(eligibilityProjection.wire.view(next), next)
        state = next
      })
    }),
    { numRuns: 200 }
  )
})
