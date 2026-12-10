import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { copy, format } from '../src/copy.ts'
import { createDelivery, rootOf, workspaceName } from '../src/deliver.ts'
import {
  DEFAULT_PREFERENCES,
  EVENT_KINDS,
  VOLUMES,
  createPreferenceStore,
  endpointOf,
  parsePreferences,
  scopedName,
  toggleMuted,
} from '../src/preferences.ts'

const placeholders = (text) =>
  [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort((a, b) => a.localeCompare(b))

/** Graph values are plain records: a parent id string, or an unknown id, or nothing. */
const parentGraph = fc.dictionary(
  fc.string({ minLength: 1, maxLength: 5 }),
  fc.option(fc.string({ minLength: 1, maxLength: 5 }), { nil: undefined })
)

function toById(raw) {
  return Object.fromEntries(
    Object.entries(raw).map(([id, parentId]) => [id, parentId === undefined ? {} : { parentId }])
  )
}

function deliverySetup({ preferences = {}, permission = 'granted', viewing = [], byId = {} } = {}) {
  const created = []
  const sounds = []
  const opened = []
  const delivery = createDelivery({
    preferences: () => ({ ...DEFAULT_PREFERENCES, desktop: true, ...preferences }),
    notifications: () => ({
      permission,
      create(title, options) {
        const notification = {
          title,
          options,
          closes: 0,
          onclick: null,
          close() {
            this.closes += 1
          },
        }
        created.push(notification)
        return notification
      },
    }),
    playSound: async (volume) => {
      sounds.push(volume)
      return true
    },
    byId: () => byId,
    isViewing: (id) => viewing.includes(id),
    text: () => ({ title: (kind) => kind, body: () => 'body', lang: 'en' }),
    open: (id) => opened.push(id),
  })
  return { delivery, created, sounds, opened }
}

await test('parsePreferences는 임의 문자열을 예외 없이 완전한 설정으로 읽고 다시 읽어도 같은 결과를 낸다', () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const parsed = parsePreferences(raw)
      assert.deepEqual(Object.keys(parsed).sort(), ['desktop', 'events', 'muted', 'sound', 'volume'])
      assert.ok(VOLUMES.includes(parsed.volume))
      assert.deepEqual(Object.keys(parsed.events).sort(), [...EVENT_KINDS].sort())
      assert.equal(new Set(parsed.muted).size, parsed.muted.length)
      assert.ok(parsed.muted.every((id) => typeof id === 'string' && id !== ''))
      assert.deepEqual(parsePreferences(JSON.stringify(parsed)), parsed)
    }),
    { numRuns: 200 }
  )
})

await test('parsePreferences는 잘못된 필드만 기본값으로 되돌리고 성한 필드는 유지한다', () => {
  fc.assert(
    fc.property(fc.anything(), fc.constantFrom(...VOLUMES), fc.boolean(), (desktop, volume, sound) => {
      fc.pre(typeof desktop !== 'boolean')
      const parsed = parsePreferences(JSON.stringify({ desktop, sound, volume }))
      assert.equal(parsed.desktop, DEFAULT_PREFERENCES.desktop)
      assert.equal(parsed.sound, sound)
      assert.equal(parsed.volume, volume)
    }),
    { numRuns: 100 }
  )
})

await test('기본 설정은 저장하고 다시 읽어도 그대로 복원된다', () => {
  assert.deepEqual(parsePreferences(null), DEFAULT_PREFERENCES)
  assert.deepEqual(parsePreferences(JSON.stringify(DEFAULT_PREFERENCES)), DEFAULT_PREFERENCES)
})

await test('rootOf는 순환하는 부모 관계에서도 끝나고 찾은 뿌리를 다시 찾아도 같은 값을 낸다', () => {
  fc.assert(
    fc.property(parentGraph, fc.string(), (raw, start) => {
      const byId = toById(raw)
      const root = rootOf(byId, start)
      assert.equal(rootOf(byId, root), root)
    }),
    { numRuns: 200 }
  )
})

await test('workspaceName은 경로의 마지막 비어 있지 않은 조각만 돌려준다', () => {
  fc.assert(
    fc.property(fc.array(fc.stringMatching(/^[^\\/]+$/)), (parts) => {
      const cwd = `/${parts.join('/')}/`
      const name = workspaceName(cwd)
      assert.equal(name, parts.length === 0 ? undefined : parts.at(-1))
      assert.ok(name === undefined || !/[\\/]/.test(name))
    }),
    { numRuns: 100 }
  )
  assert.equal(workspaceName(undefined), undefined)
  assert.equal(workspaceName(''), undefined)
  assert.equal(workspaceName('C:\\work\\app\\'), 'app')
})

await test('format은 아는 자리표시자만 바꾸고 모르는 자리표시자는 그대로 둔다', () => {
  const name = fc.stringMatching(/^[A-Za-z][A-Za-z0-9_]*$/)
  fc.assert(
    fc.property(fc.string(), name, fc.string(), (template, key, value) => {
      const result = format(`${template}{${key}}`, { [key]: value })
      assert.ok(result.endsWith(value))
      assert.ok(!result.includes(`{${key}}`))
      assert.equal(format('{unknown}', {}), '{unknown}')
    }),
    { numRuns: 100 }
  )
})

await test(
  '반례: format은 Object.prototype에 있는 이름을 모르는 자리표시자로도 채운다',
  { todo: '반례: format("{constructor}", {})가 "{constructor}" 대신 함수 문자열을 돌려준다' },
  () => {
    // name in values는 상속된 속성까지 찾으므로 모르는 자리표시자가 남지 않는다는 불변식이 깨진다.
    assert.equal(format('{constructor}', {}), '{constructor}')
  }
)

await test('copy의 모든 언어는 영어와 같은 키와 자리표시자를 가지며 비어 있지 않다', () => {
  const keys = Object.keys(copy.en).sort()
  for (const [language, words] of Object.entries(copy)) {
    assert.deepEqual(Object.keys(words).sort(), keys, language)
    for (const key of keys) {
      assert.ok(words[key].trim().length > 0, `${language}.${key}`)
      assert.deepEqual(placeholders(words[key]), placeholders(copy.en[key]), `${language}.${key}`)
    }
  }
})

await test('toggleMuted는 세션을 중복 없이 담고 해제하면 모두 지우며 다른 설정은 유지한다', () => {
  fc.assert(
    fc.property(fc.uniqueArray(fc.string()), fc.string(), fc.boolean(), (muted, id, flag) => {
      const before = { ...DEFAULT_PREFERENCES, muted }
      const after = toggleMuted(before, id, flag)
      assert.equal(after.muted.includes(id), flag)
      assert.equal(new Set(after.muted).size, after.muted.length)
      // Muting always leaves exactly one entry, even when earlier storage had duplicates.
      assert.equal(
        toggleMuted({ ...before, muted: [...muted, id, id] }, id, true).muted.filter((x) => x === id).length,
        1
      )
      assert.deepEqual(
        { desktop: after.desktop, sound: after.sound, volume: after.volume, events: after.events },
        { desktop: before.desktop, sound: before.sound, volume: before.volume, events: before.events }
      )
    }),
    { numRuns: 100 }
  )
})

await test('endpointOf는 문서 기준 URL에서 같은 끝점을 다시 계산해도 바뀌지 않고 scopedName에 끝점과 용도를 담는다', () => {
  fc.assert(
    fc.property(fc.webUrl(), fc.string(), (url, part) => {
      const endpoint = endpointOf(url)
      assert.equal(endpointOf(endpoint), endpoint)
      const name = scopedName(endpoint, part)
      assert.ok(name.startsWith('dungsil.notifications.v1:'))
      assert.ok(name.includes(part))
      assert.ok(name.endsWith(endpoint))
    }),
    { numRuns: 100 }
  )
})

await test('createPreferenceStore는 저장소가 거부해도 이 페이지의 선택을 유지하고 저장되면 같은 값으로 복원된다', () => {
  fc.assert(
    fc.property(fc.boolean(), fc.boolean(), (desktop, sound) => {
      const saved = new Map()
      const storage = {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => saved.set(key, value),
      }
      const store = createPreferenceStore({ key: 'k', storage })
      store.update((value) => ({ ...value, desktop, sound }))
      assert.deepEqual(parsePreferences(saved.get('k')), store.getSnapshot())
      store.dispose()

      const denied = createPreferenceStore({
        key: 'k',
        storage: {
          getItem: () => {
            throw new Error('denied')
          },
          setItem: () => {
            throw new Error('denied')
          },
        },
      })
      denied.update((value) => ({ ...value, desktop, sound }))
      assert.equal(denied.getSnapshot().desktop, desktop)
      assert.equal(denied.getSnapshot().sound, sound)
      denied.dispose()
    }),
    { numRuns: 50 }
  )
})

await test('createDelivery는 같은 이벤트의 알림을 겹쳐 두지 않고 거두면 한 번만 닫는다', () => {
  fc.assert(
    fc.property(fc.array(fc.stringMatching(/^k[0-3]$/)), (keys) => {
      const { delivery, created } = deliverySetup()
      for (const key of keys) delivery.deliver({ key, kind: 'approval', sessionId: 's' })
      const live = created.filter((notification) => notification.closes === 0)
      assert.equal(new Set(live.map((notification) => notification.options.tag)).size, live.length)
      for (const notification of created) {
        if (notification.closes === 0) assert.ok(keys.includes(notification.options.tag))
      }
      const first = created[0]
      if (first) {
        delivery.withdraw(first.options.tag)
        delivery.withdraw(first.options.tag)
        assert.equal(first.closes, 1)
      }
    }),
    { numRuns: 50 }
  )
})

await test('createDelivery는 보고 있거나 음소거한 대화에는 알림과 소리를 내지 않는다', () => {
  fc.assert(
    fc.property(fc.boolean(), fc.boolean(), (desktop, sound) => {
      const { delivery, created, sounds } = deliverySetup({
        preferences: { desktop, sound },
        viewing: ['s'],
      })
      delivery.deliver({ key: 'k', kind: 'completed', sessionId: 's' })
      assert.equal(created.length, 0)
      assert.equal(sounds.length, 0)

      const muted = deliverySetup({
        preferences: { desktop, sound, muted: ['root'] },
        byId: { root: {}, child: { parentId: 'root' } },
      })
      muted.delivery.deliver({ key: 'k', kind: 'completed', sessionId: 'child' })
      assert.equal(muted.created.length, 0)
      assert.equal(muted.sounds.length, 0)
    }),
    { numRuns: 50 }
  )
})
