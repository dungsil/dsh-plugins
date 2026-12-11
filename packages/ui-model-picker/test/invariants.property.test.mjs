import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { availableFavorite, nextFavorite, sameFavorite } from '../src/favorites.ts'
import { transition } from '../src/interaction.ts'
import { confirmedBlank, selectionMemory } from '../src/retention.ts'

const selection = fc.record(
  {
    provider: fc.string({ minLength: 1 }),
    model: fc.string({ minLength: 1 }),
    reasoningEffort: fc.option(fc.string(), { nil: undefined }),
  },
  { requiredKeys: ['provider', 'model'] }
)
const normalized = (value) => JSON.parse(JSON.stringify(value))

const gesture = fc.constantFrom(null, 'pointer', 'keyboard')
const action = fc.oneof(
  fc.record({ type: fc.constant('sync'), selected: fc.nat({ max: 20 }) }),
  fc.record({ type: fc.constant('begin'), gesture: fc.constantFrom('pointer', 'keyboard') }),
  fc.record({ type: fc.constant('change'), index: fc.nat({ max: 20 }) }),
  fc.record({ type: fc.constant('commit'), gesture }),
  fc.record({ type: fc.constant('cancel') })
)

await test('즐겨찾기 동등성은 구조적 값과 일치하는 동치 관계이다', () => {
  fc.assert(
    fc.property(selection, selection, selection, (a, b, c) => {
      assert.equal(sameFavorite(a, a), true)
      assert.equal(sameFavorite(a, { ...a }), true)
      assert.equal(sameFavorite(a, b), sameFavorite(b, a))
      if (sameFavorite(a, b) && sameFavorite(b, c)) assert.equal(sameFavorite(a, c), true)
    }),
    { numRuns: 300 }
  )
})

await test('슬라이더 전이는 매 단계 후에도 유효한 상태를 유지하고 확정 규칙을 지킨다', () => {
  fc.assert(
    fc.property(fc.array(action, { maxLength: 60 }), (actions) => {
      let state = { selected: 0, draft: 0, gesture: null }
      for (const next of actions) {
        const before = state
        const result = transition(before, next)
        state = result.state
        assert.ok(Number.isInteger(state.selected) && state.selected >= 0)
        assert.ok(Number.isInteger(state.draft) && state.draft >= 0)
        assert.ok([null, 'pointer', 'keyboard'].includes(state.gesture))
        if (next.type === 'sync') {
          if (before.selected === next.selected) assert.strictEqual(state, before)
          else assert.deepEqual(state, { selected: next.selected, draft: next.selected, gesture: null })
        } else if (next.type === 'cancel') {
          assert.deepEqual(state, { ...before, draft: before.selected, gesture: null })
        } else if (next.type === 'commit') {
          if (before.gesture !== next.gesture) {
            assert.strictEqual(result.state, before)
            assert.equal(result.commit, undefined)
          } else {
            assert.equal(state.gesture, null)
            if (before.draft === before.selected) assert.equal(result.commit, undefined)
            else {
              assert.equal(result.commit, before.draft)
              assert.equal(state.draft, before.draft)
              assert.equal(state.selected, before.selected)
            }
          }
        } else if (next.type === 'change' && before.gesture === null) {
          // 포인터나 키보드 조작 없이 온 변경(보조 기술)은 즉시 한 번 확정한다.
          assert.equal(result.commit, next.index === before.selected ? undefined : next.index)
          assert.equal(state.gesture, null)
        } else {
          assert.equal(result.commit, undefined)
        }
      }
    }),
    { numRuns: 200 }
  )
})

const groupArbitrary = fc.array(
  fc.record({
    id: fc.string({ minLength: 1 }),
    models: fc.array(
      fc.record({
        id: fc.string({ minLength: 1 }),
        reasoning: fc.option(
          fc.record({
            efforts: fc.uniqueArray(fc.record({ id: fc.string({ minLength: 1 }) }), {
              maxLength: 4,
              selector: (effort) => effort.id,
            }),
          }),
          { nil: undefined }
        ),
      }),
      { maxLength: 4 }
    ),
  }),
  { maxLength: 3 }
)

await test('다음 즐겨찾기는 사용할 수 있는 항목만 돌려주고 그 수만큼 돌면 처음으로 돌아온다', () => {
  fc.assert(
    fc.property(fc.array(selection, { maxLength: 6 }), groupArbitrary, (favorites, groups) => {
      const unique = favorites.filter(
        (favorite, index) => favorites.findIndex((other) => sameFavorite(other, favorite)) === index
      )
      const usable = unique.filter((favorite) => availableFavorite(groups, favorite))
      const first = usable[0]
      if (!first) return
      const model = availableFavorite(groups, first)
      assert.ok(groups.some((group) => group.id === first.provider && group.models.includes(model)))
      if (usable.length < 2) {
        assert.equal(nextFavorite(unique, groups, first), null)
        return
      }
      let current = first
      const seen = []
      for (let step = 0; step < usable.length; step++) {
        current = nextFavorite(unique, groups, current)
        assert.notEqual(current, null)
        assert.ok(availableFavorite(groups, current))
        seen.push(current)
      }
      assert.equal(sameFavorite(seen.at(-1), first), true)
      assert.equal(new Set(seen.slice(0, -1).map((value) => JSON.stringify(normalized(value)))).size, usable.length - 1)
    }),
    { numRuns: 200 }
  )
})

await test('저장한 모델 선택은 같은 저장소를 쓰는 모든 기억에서 그대로 읽힌다', () => {
  fc.assert(
    fc.property(selection, (value) => {
      const data = new Map()
      const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, text) => data.set(key, text) }
      const writer = selectionMemory(storage)
      writer.write(value)
      assert.deepEqual(normalized(writer.read()), normalized(value))
      assert.deepEqual(normalized(selectionMemory(storage).read()), normalized(value))
    }),
    { numRuns: 200 }
  )
})

await test('손상된 저장 값은 예외 없이 버리고 읽을 수 있는 선택만 남긴다', () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const data = new Map()
      const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, text) => data.set(key, text) }
      const memory = selectionMemory(storage)
      memory.write({ provider: 'p', model: 'm' })
      const [key] = data.keys()
      data.set(key, raw)
      let value
      assert.doesNotThrow(() => {
        value = selectionMemory(storage).read()
      })
      if (value !== undefined) {
        assert.equal(typeof value.provider, 'string')
        assert.ok(value.provider.length > 0)
        assert.equal(typeof value.model, 'string')
        assert.ok(value.model.length > 0)
        assert.ok(value.reasoningEffort === undefined || typeof value.reasoningEffort === 'string')
      }
    }),
    { numRuns: 200 }
  )
})

await test('빈 세션 확인은 임의의 메타데이터와 선택에 대해서도 불리언이나 미확인만 돌려준다', () => {
  fc.assert(
    fc.property(fc.boolean(), fc.jsonValue(), fc.jsonValue(), (blank, metadata, selected) => {
      const result = confirmedBlank(blank, metadata, selected)
      assert.ok(result === true || result === false || result === undefined)
      if (!blank) assert.equal(result, false)
      if (typeof selected === 'object' && selected !== null && 'next' in selected && selected.next != null)
        assert.equal(result, false)
    }),
    { numRuns: 300 }
  )
})
