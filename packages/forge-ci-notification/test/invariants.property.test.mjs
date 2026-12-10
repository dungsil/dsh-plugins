import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { failureNotice } from '../src/notice.ts'
import { projection } from '../src/projection.ts'

const spliced = (sources) => ({
  type: 'agent/inbox/spliced',
  data: { inserted: sources.map((source) => ({ content: [], source })) },
})

const sourceArb = fc.oneof(
  fc.constant(undefined),
  fc.record({ kind: fc.constant('forge-ci-notification'), dedupKey: fc.string() }),
  fc.record({ kind: fc.constant('forge-ci-notification'), dedupKey: fc.constantFrom(null, 7, undefined) }),
  fc.record({ kind: fc.constant('another-source'), dedupKey: fc.string() })
)

const eventArb = fc.oneof(
  fc.array(sourceArb).map(spliced),
  fc.record({ type: fc.string().map((type) => `other/${type}`), data: fc.anything() })
)

const expectedKeys = (events) => {
  const keys = []
  for (const event of events) {
    if (event.type !== 'agent/inbox/spliced' || !Array.isArray(event.data?.inserted)) continue
    for (const { source } of event.data.inserted) {
      if (
        source?.kind === 'forge-ci-notification' &&
        typeof source.dedupKey === 'string' &&
        !keys.includes(source.dedupKey)
      ) {
        keys.push(source.dedupKey)
      }
    }
  }
  return keys
}

await test('투영은 수락된 알림 키를 처음 본 순서로 중복 없이 모으고 스키마를 지킨다', () => {
  fc.assert(
    fc.property(fc.array(eventArb, { maxLength: 30 }), (events) => {
      let state = projection.init()
      for (const event of events) state = projection.apply(state, event)
      assert.deepEqual(state.delivered, expectedKeys(events))
      assert.equal(new Set(state.delivered).size, state.delivered.length)
      assert.doesNotThrow(() => projection.stateSchema.parse(state))
    }),
    { numRuns: 200 }
  )
})

await test('같은 알림 기록을 다시 적용해도 상태를 새로 만들지 않는다', () => {
  fc.assert(
    fc.property(fc.array(sourceArb, { maxLength: 10 }), (sources) => {
      const event = spliced(sources)
      const once = projection.apply(projection.init(), event)
      const twice = projection.apply(once, event)
      assert.equal(twice, once)
    }),
    { numRuns: 200 }
  )
})

const checkArb = fc.record({
  state: fc.constantFrom('failure', 'success', 'pending', 'error'),
  name: fc.string(),
  url: fc.oneof(fc.constant(null), fc.string()),
})
const noticeInputArb = fc.record({
  checks: fc.array(checkArb, { maxLength: 25 }),
  checksTruncated: fc.boolean(),
  headSha: fc.string(),
  title: fc.string(),
  url: fc.string(),
})
const payloadOf = (text) => JSON.parse(text.slice(text.indexOf('{')))

await test('CI 실패 알림은 외부 값을 JSON으로만 싣고 필드마다 길이를 제한한다', () => {
  fc.assert(
    fc.property(noticeInputArb, fc.string(), (snapshot, dedupKey) => {
      const message = failureNotice(snapshot, dedupKey)
      const part = message.content[0]
      assert.equal(part.type, 'text')
      const payload = payloadOf(part.text)
      const failed = snapshot.checks.filter((check) => check.state === 'failure')
      assert.equal(payload.checksTruncated, snapshot.checksTruncated || failed.length > 20)
      assert.equal(payload.failedChecks.length, Math.min(failed.length, 20))
      for (const check of payload.failedChecks) {
        assert.ok(check.name.length <= 200)
        assert.ok(check.url === null || check.url.length <= 2000)
      }
      assert.equal(payload.headSha, snapshot.headSha.slice(0, 200))
      assert.equal(payload.title, snapshot.title.slice(0, 500))
      assert.equal(payload.url, snapshot.url.slice(0, 2000))
      assert.deepEqual(message.source, {
        dedupKey,
        form: 'notice',
        kind: 'forge-ci-notification',
        summary: 'PR CI 실패',
      })
      assert.equal(failureNotice(snapshot, dedupKey).content[0].text, part.text)
    }),
    { numRuns: 100 }
  )
})
