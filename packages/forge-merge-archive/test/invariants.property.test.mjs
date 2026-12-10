import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { archiveReady, countsTowardArchive, mergedUrls, stateOf } from '../src/archive.ts'
import { ARCHIVED_RECORD, mergeArchiveProjection } from '../src/projection.ts'

const ref = {
  number: 7,
  repository: { forge: 'github', host: 'github.com', name: 'repo', owner: 'owner' },
}

const entryOf = (state, origin = 'created') => ({
  origin,
  ref,
  update:
    state === 'unpolled' ? null : state === 'failed' ? { error: new Error('offline') } : { snapshot: { ref, state } },
  url: `https://github.com/owner/repo/pull/${String(state)}-${origin}`,
})

const KINDS = [
  entryOf('merged', 'created'),
  entryOf('closed', 'created'),
  entryOf('open', 'created'),
  entryOf('unpolled', 'created'),
  entryOf('failed', 'created'),
  entryOf('merged', 'discovered'),
  entryOf('closed', 'discovered'),
  entryOf('merged', 'referenced'),
  entryOf('open', 'tracked'),
  { ...entryOf('merged'), ref: null },
]
const sequences = [[], ...KINDS.map((kind) => [kind])]
for (const first of KINDS) for (const second of KINDS) sequences.push([first, second])
for (const first of KINDS) for (const second of KINDS) for (const third of KINDS) sequences.push([first, second, third])

/** archive.ts의 주석을 그대로 옮긴 독립 판정. */
const expectedReady = (entries) => {
  const counted = entries.filter((entry) => entry.ref !== null && ['created', 'discovered'].includes(entry.origin))
  const states = counted.map(stateOf)
  return (
    counted.length > 0 && states.every((state) => state === 'merged' || state === 'closed') && states.includes('merged')
  )
}

await test('보관 판정은 작은 정의역 전체에서 열린 요청·미폴링·실패를 막고 머지 하나를 요구한다', () => {
  for (const entries of sequences) {
    assert.equal(archiveReady(entries), expectedReady(entries), JSON.stringify(entries.map(stateOf)))
  }
})

await test('보관 준비가 되면 근거 URL은 비어 있지 않고 모두 이 세션의 머지 요청이다', () => {
  for (const entries of sequences) {
    if (!archiveReady(entries)) continue
    const urls = mergedUrls(entries)
    assert.ok(urls.length > 0)
    const merged = entries.filter((entry) => countsTowardArchive(entry) && stateOf(entry) === 'merged')
    assert.deepEqual(
      urls,
      merged.map((entry) => entry.url)
    )
  }
})

await test('조회·수동 연결로 붙은 요청이나 공급자가 모르는 URL은 보관 판정을 바꾸지 않는다', () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom(...KINDS), { maxLength: 6 }),
      fc.constantFrom('referenced', 'tracked'),
      fc.constantFrom('merged', 'closed', 'open', 'unpolled', 'failed'),
      (entries, origin, state) => {
        assert.equal(archiveReady([...entries, entryOf(state, origin)]), archiveReady(entries))
        assert.equal(archiveReady([...entries, { ...entryOf(state), ref: null }]), archiveReady(entries))
      }
    ),
    { numRuns: 100 }
  )
})

const archivedEvent = (data) => ({ type: ARCHIVED_RECORD, data, ignorable: true, seq: 0, time: 0 })
const eventArb = fc.oneof(
  fc.array(fc.string(), { maxLength: 4 }).map((urls) => archivedEvent({ urls })),
  fc.anything().map((data) => archivedEvent(data)),
  fc.anything().map((data) => ({ type: 'plugin:other/record', data, ignorable: true, seq: 0, time: 0 }))
)

await test('보관 투영은 유효한 URL을 처음 본 순서로 모으고 스키마를 지킨다', () => {
  fc.assert(
    fc.property(fc.array(eventArb, { maxLength: 20 }), (events) => {
      let state = mergeArchiveProjection.init()
      for (const event of events) state = mergeArchiveProjection.apply(state, event)
      const expected = []
      for (const event of events) {
        if (event.type !== ARCHIVED_RECORD || !Array.isArray(event.data?.urls)) continue
        if (!event.data.urls.every((url) => typeof url === 'string')) continue
        for (const url of event.data.urls) if (!expected.includes(url)) expected.push(url)
      }
      assert.deepEqual([...new Set(state.archived)], expected)
      assert.doesNotThrow(() => mergeArchiveProjection.stateSchema.parse(state))
    }),
    { numRuns: 200 }
  )
})

await test(
  '한 기록 안의 중복 URL은 걸러지지 않는다',
  { todo: '반례: 같은 기록이 중복 URL을 담으면 archived에 중복이 남는다' },
  () => {
    const url = 'https://github.com/owner/repo/pull/7'
    const state = mergeArchiveProjection.apply(mergeArchiveProjection.init(), archivedEvent({ urls: [url, url] }))
    assert.deepEqual(state.archived, [url])
  }
)

await test('같은 보관 기록을 다시 적용해도 상태를 새로 만들지 않는다', () => {
  fc.assert(
    fc.property(fc.array(fc.string(), { maxLength: 4 }), (urls) => {
      const event = archivedEvent({ urls })
      const once = mergeArchiveProjection.apply(mergeArchiveProjection.init(), event)
      assert.equal(mergeArchiveProjection.apply(once, event), once)
    }),
    { numRuns: 100 }
  )
})
