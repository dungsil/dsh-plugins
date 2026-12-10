import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { placeSessions } from '../src/inbox.ts'
import { countFooterSections } from '../src/footer-counts.ts'
import { dictionaries } from '../src/locale.ts'
import { automationSessionIds, createScheduleLink, toWakeTasks } from '../src/schedule-link.ts'
import { parseSnooze, pruneSnooze, serializeSnooze, snoozeDeadline, snoozeDelay, untilVerdict } from '../src/snooze.ts'
import { nextWake } from '../src/agent-wake.ts'
import { hasPendingHumanInput } from '../src/worktree-activity.ts'

const NOW = 1_800_000_000_000

function buildList(entries) {
  return {
    ids: entries.map((entry) => entry.id),
    byId: Object.fromEntries(
      entries.map((entry) => [
        entry.id,
        {
          running: entry.running,
          blank: entry.blank,
          origin: entry.origin,
          retainedBy: { mainView: entry.retained },
          updatedAt: entry.updatedAt,
        },
      ])
    ),
    projectionsBySession: {},
  }
}

const rowEntry = fc.record({
  id: fc.string({ minLength: 1, maxLength: 4 }),
  running: fc.boolean(),
  blank: fc.boolean(),
  origin: fc.constantFrom(undefined, 'subagent'),
  retained: fc.nat({ max: 1 }),
  updatedAt: fc.integer({ min: -1_000, max: 1_000 }),
})
const entriesArb = fc.uniqueArray(rowEntry, { selector: (entry) => entry.id, maxLength: 8 })

await test('placeSessions는 하위 에이전트를 빼고 중복 없이 정렬하며 보관된 세션은 항상 마지막 구역에 둔다', () => {
  fc.assert(
    fc.property(
      entriesArb,
      fc.uniqueArray(fc.string({ minLength: 1, maxLength: 4 })),
      fc.uniqueArray(fc.string({ minLength: 1, maxLength: 4 })),
      (entries, pinned, archived) => {
        const list = buildList(entries)
        const { order, placements } = placeSessions(list, new Map(), pinned, archived)
        assert.equal(new Set(order).size, order.length)
        assert.deepEqual(
          new Set(order),
          new Set(
            list.ids.filter((id) => {
              const value = list.byId[id]
              return value.origin !== 'subagent' && (!value.blank || value.retainedBy.mainView > 0)
            })
          )
        )
        assert.deepEqual(
          [...placements.keys()].sort((a, b) => a.localeCompare(b)),
          [...list.ids].sort((a, b) => a.localeCompare(b))
        )
        for (const id of order) {
          const row = list.byId[id]
          assert.ok(!row.blank || row.retainedBy.mainView > 0)
          if (archived.includes(id)) assert.equal(placements.get(id).section, 'Archived')
          if (pinned.includes(id) && !archived.includes(id)) assert.equal(placements.get(id).section, 'Pinned')
        }
        const rank = { Pinned: 0, Inbox: 1, Working: 2, Archived: 3, Snoozed: 4 }
        for (let index = 1; index < order.length; index++) {
          const left = list.byId[order[index - 1]]
          const right = list.byId[order[index]]
          // Blank rows sort first, so blank flags only go from true to false.
          assert.ok(Number(right.blank) - Number(left.blank) <= 0)
          if (left.blank === right.blank) {
            const leftRank = rank[placements.get(order[index - 1]).section]
            const rightRank = rank[placements.get(order[index]).section]
            assert.ok(leftRank <= rightRank)
            if (leftRank === rightRank) assert.ok(left.updatedAt >= right.updatedAt)
          }
        }
      }
    ),
    { numRuns: 100 }
  )
})

await test('placeSessions는 대기 중인 요청을 작업 중보다 앞선 받은편지함에 두고 활동이 끝난 자동화 대상은 잠시 숨김으로 둔다', () => {
  const entries = [
    { id: 'busy', running: true, blank: false, retained: 0, updatedAt: 1 },
    { id: 'asking', running: true, blank: false, retained: 0, updatedAt: 2 },
    { id: 'automation', running: false, blank: false, retained: 0, updatedAt: 3 },
    { id: 'snoozed', running: false, blank: false, retained: 0, updatedAt: 4 },
  ]
  const statuses = new Map([
    ['busy', { running: true, completionUnread: true }],
    ['asking', { running: true, pendingInteraction: { key: 'k', kind: 'approval', sessionId: 'asking' } }],
    ['automation', { running: false, completionUnread: false }],
  ])
  const { placements } = placeSessions(
    buildList(entries),
    statuses,
    [],
    [],
    new Set(),
    new Set(['snoozed']),
    new Set(['automation'])
  )
  assert.equal(placements.get('asking').section, 'Inbox')
  assert.equal(placements.get('busy').section, 'Working')
  assert.equal(placements.get('automation').section, 'Snoozed')
  assert.equal(placements.get('snoozed').section, 'Snoozed')
})

await test('countFooterSections는 들어온 행을 모두 한 구역씩 센다', () => {
  fc.assert(
    fc.property(fc.array(fc.constantFrom('Working', 'Archived', 'Snoozed')), (sections) => {
      const counts = countFooterSections(sections)
      assert.equal(
        Object.values(counts).reduce((sum, value) => sum + value, 0),
        sections.length
      )
      for (const section of ['Working', 'Archived', 'Snoozed']) {
        assert.equal(counts[section], sections.filter((value) => value === section).length)
      }
    }),
    { numRuns: 100 }
  )
})

await test('로케일 사전은 모든 언어가 영어와 같은 키를 가지고 비어 있지 않다', () => {
  const keys = Object.keys(dictionaries.en).sort()
  for (const [language, dictionary] of Object.entries(dictionaries)) {
    assert.deepEqual(Object.keys(dictionary).sort(), keys, language)
    for (const key of keys) assert.ok(dictionary[key].trim().length > 0, `${language}.${key}`)
  }
})

await test('parseSnooze는 어떤 문자열도 예외 없이 유효한 항목만 담고 저장 후 다시 읽으면 그대로 복원된다', () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const parsed = parseSnooze(raw, NOW)
      for (const entry of parsed.values()) {
        assert.ok(
          (typeof entry === 'number' && Number.isFinite(entry) && entry > NOW) ||
            (typeof entry === 'object' && Number.isFinite(entry.agent))
        )
      }
      assert.deepEqual(parseSnooze(serializeSnooze(parsed), NOW), parsed)
    }),
    { numRuns: 150 }
  )
})

await test('pruneSnooze는 깨어날 항목만 지우고 남은 항목은 바꾸지 않는다', () => {
  const entry = fc.oneof(
    fc.integer({ min: NOW - 1000, max: NOW + 1000 }),
    fc.record({ agent: fc.integer({ min: NOW - 1000, max: NOW + 1000 }) })
  )
  fc.assert(
    fc.property(fc.dictionary(fc.string({ minLength: 1, maxLength: 4 }), entry), (raw) => {
      const entries = new Map(Object.entries(raw))
      const kept = pruneSnooze(entries, NOW)
      for (const [id, value] of kept) assert.deepEqual(value, entries.get(id))
      for (const [id] of entries) {
        if (!kept.has(id)) assert.ok(typeof entries.get(id) === 'number' && entries.get(id) <= NOW)
      }
      if (kept.size === entries.size) assert.equal(kept, entries)
    }),
    { numRuns: 100 }
  )
})

await test('untilVerdict는 약속한 시각이 지나야 깨우고 snoozeDelay는 그 시각까지 기다린다', () => {
  fc.assert(
    fc.property(fc.integer(), fc.integer(), (until, now) => {
      const verdict = untilVerdict(until, now)
      assert.equal(verdict.wake, until <= now)
      if (!verdict.wake) assert.equal(verdict.recheckAt, until)
    }),
    { numRuns: 100 }
  )
  fc.assert(
    fc.property(fc.integer({ min: NOW, max: NOW + 10 * 60_000 }), (now) => {
      const entries = new Map([
        ['a', now + 60_000],
        ['b', now + 180_000],
      ])
      assert.equal(snoozeDelay(entries, now), 60_000 + 50)
      assert.equal(snoozeDelay(new Map(), now), undefined)
    }),
    { numRuns: 20 }
  )
})

await test('snoozeDeadline은 선택한 시간만큼 미래이고 내일 아침은 다음 날 9시이다', () => {
  fc.assert(
    fc.property(fc.integer({ min: NOW, max: NOW + 10 * 24 * 3_600_000 }), (now) => {
      for (const choice of ['30m', '1h', '3h', 'tomorrow']) {
        assert.ok(snoozeDeadline(choice, now) > now)
      }
      const tomorrow = new Date(snoozeDeadline('tomorrow', now))
      assert.equal(tomorrow.getHours(), 9)
      assert.equal(tomorrow.getMinutes(), 0)
      const expected = new Date(now)
      expected.setDate(expected.getDate() + 1)
      assert.deepEqual(
        [tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate()],
        [expected.getFullYear(), expected.getMonth(), expected.getDate()]
      )
    }),
    { numRuns: 100 }
  )
})

await test('automationSessionIds는 예약 대상과 실제 전달 대상을 모두 모으고 toWakeTasks는 기존 세션 대상만 남긴다', () => {
  const entry = fc.record({
    id: fc.string(),
    status: fc.constantFrom('active', 'paused', 'finished'),
    scheduledAt: fc.oneof(fc.constant('2026-01-01T00:00:00Z'), fc.constant('not a date')),
    target: fc.record({
      kind: fc.constantFrom('session', 'new_once', 'new_recurring', 'manual'),
      sessionId: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
    }),
    deliveredSessionIds: fc.option(fc.array(fc.string({ minLength: 1 })), { nil: undefined }),
    lastDelivery: fc.option(
      fc.record({
        deliveredAt: fc.oneof(fc.constant('2026-01-01T00:00:00Z'), fc.constant('nope')),
        targetSessionId: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
      }),
      { nil: undefined }
    ),
  })
  fc.assert(
    fc.property(fc.array(entry), (entries) => {
      const ids = automationSessionIds(entries)
      for (const item of entries) {
        for (const id of item.deliveredSessionIds ?? []) assert.ok(ids.has(id))
        if ((item.target.kind === 'session' || item.target.kind === 'new_once') && item.target.sessionId) {
          assert.ok(ids.has(item.target.sessionId))
        }
        if (item.lastDelivery?.targetSessionId) assert.ok(ids.has(item.lastDelivery.targetSessionId))
      }
      const tasks = toWakeTasks(entries)
      // One task per qualifying entry, in entry order; `active` belongs to that entry, not to its session.
      const sources = entries.filter(
        (item) =>
          item.target.kind === 'session' &&
          item.target.sessionId !== undefined &&
          Number.isFinite(Date.parse(item.scheduledAt))
      )
      assert.equal(tasks.length, sources.length)
      tasks.forEach((task, index) => {
        assert.equal(typeof task.sessionId, 'string')
        assert.ok(Number.isFinite(task.scheduledAt))
        assert.equal(task.sessionId, sources[index].target.sessionId)
        assert.equal(task.active, sources[index].status === 'active')
      })
    }),
    { numRuns: 100 }
  )
})

await test('nextWake는 그 세션에 전달되는 활성 작업 중 가장 이른 시각만 돌려준다', () => {
  const task = fc.record({
    sessionId: fc.string({ minLength: 1, maxLength: 3 }),
    active: fc.boolean(),
    scheduledAt: fc.integer({ min: -1000, max: 1000 }),
    deliveredAt: fc.option(fc.integer(), { nil: undefined }),
  })
  fc.assert(
    fc.property(fc.array(task), fc.string({ minLength: 1, maxLength: 3 }), (tasks, sessionId) => {
      const result = nextWake(tasks, sessionId)
      const matching = tasks.filter((item) => item.sessionId === sessionId && item.active)
      if (matching.length === 0) assert.equal(result, undefined)
      else {
        assert.equal(result, Math.min(...matching.map((item) => item.scheduledAt)))
        for (const item of matching) assert.ok(result <= item.scheduledAt)
      }
    }),
    { numRuns: 100 }
  )
})

await test('createScheduleLink는 읽기 전에는 미정, 성공 뒤에만 확정하며 해제하면 다시 사용할 수 없다고 답한다', async () => {
  const entries = [
    { status: 'active', scheduledAt: '2026-01-01T00:00:00Z', target: { kind: 'session', sessionId: 's1' } },
  ]
  const link = createScheduleLink()
  const seen = []
  const stop = link.subscribe(() => seen.push(link.getSnapshot()))
  assert.equal(link.getSnapshot().available, false)
  const detach = link.attach({
    list: async () => ({ ok: true, value: entries }),
    prompt: async () => ({ ok: true }),
    subscribeChanged: () => () => {},
    subscribeReset: () => () => {},
  })
  assert.equal(link.getSnapshot().available, true)
  assert.equal(link.getSnapshot().settled, false)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(link.getSnapshot().settled, true)
  assert.deepEqual(link.getSnapshot().sessionIds, automationSessionIds(entries))
  assert.deepEqual(link.getSnapshot().tasks, toWakeTasks(entries))
  assert.ok(seen.length >= 2)
  detach()
  assert.equal(link.getSnapshot().available, false)
  assert.equal(await link.request('s1', 'hello'), false)
  stop()
})

await test('createScheduleLink는 늦게 도착한 이전 읽기를 버리고 실패한 읽기는 마지막 성공 값을 지킨다', async () => {
  const resolvers = []
  const link = createScheduleLink()
  link.attach({
    list: () => new Promise((resolve) => resolvers.push(resolve)),
    prompt: async () => ({ ok: true }),
    subscribeChanged: () => () => {},
    subscribeReset: () => () => {},
  })
  resolvers[0]({
    ok: true,
    value: [{ status: 'active', scheduledAt: '2026-01-01T00:00:00Z', target: { kind: 'session', sessionId: 'old' } }],
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([...link.getSnapshot().sessionIds], ['old'])
  link.attach({
    list: async () => ({ ok: false }),
    prompt: async () => ({ ok: true }),
    subscribeChanged: () => () => {},
    subscribeReset: () => () => {},
  })
  await new Promise((resolve) => setImmediate(resolve))
  // 새 연결의 실패한 읽기는 이전 연결의 값을 되살리지 않는다.
  assert.equal(link.getSnapshot().settled, false)
})

await test('hasPendingHumanInput은 어떤 값에도 예외 없이 답하고 사람이 보낸 내용이 있는 메시지만 참이다', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      assert.equal(typeof hasPendingHumanInput(value), 'boolean')
      if (hasPendingHumanInput(value)) {
        assert.equal(typeof value, 'object')
        assert.ok(value !== null)
      }
    }),
    { numRuns: 100 }
  )
  const message = (source, content, role = 'user') => ({ role, source, content })
  const inbox = (messages) => ({ 'next-turn': messages })
  assert.equal(hasPendingHumanInput(inbox([message({ kind: 'user' }, [{ type: 'text', text: ' hi ' }])])), true)
  assert.equal(hasPendingHumanInput(inbox([message({ kind: 'user' }, [{ type: 'text', text: ' \n\t ' }])])), false)
  assert.equal(hasPendingHumanInput(inbox([message({ kind: 'user' }, [{ type: 'image' }])])), true)
  assert.equal(hasPendingHumanInput(inbox([message({ kind: 'user' }, [{ type: 'file' }])])), true)
  assert.equal(hasPendingHumanInput(inbox([message({ kind: 'tool' }, [{ type: 'text', text: 'hi' }])])), false)
  assert.equal(
    hasPendingHumanInput(inbox([message({ kind: 'user' }, [{ type: 'text', text: 'hi' }], 'assistant')])),
    false
  )
  assert.equal(
    hasPendingHumanInput({
      'next-step': [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }],
    }),
    true
  )
  assert.equal(hasPendingHumanInput(null), false)
  assert.equal(hasPendingHumanInput([]), false)
})
