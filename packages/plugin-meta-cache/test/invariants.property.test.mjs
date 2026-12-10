import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { installMetaCache } from '../src/cache.ts'

const PARENT = 'file:///profile/'

/** 시계를 고정해 재읽기가 끼어들지 않는 결정적 캐시 환경을 만든다. */
const harness = (overrides = {}) => {
  const service = {
    resolution: {},
    calls: [],
    values: new Map(),
    clock: { now: 0 },
    metaOf(specifier, parentURL) {
      this.calls.push(`${parentURL}|${specifier}`)
      return this.values.get(`${parentURL}|${specifier}`)
    },
  }
  const cache = installMetaCache(service, {
    now: () => service.clock.now,
    revalidateIntervalMs: 1_000_000,
    yieldToLoop: async () => {
      await Promise.resolve()
    },
    ...overrides,
  })
  return { cache, service }
}

await test('임의의 읽기 순서에서도 용량을 넘지 않고 가장 최근에 읽은 키만 남긴다', () => {
  fc.assert(
    fc.property(
      fc.array(fc.integer({ min: 0, max: 6 }), { maxLength: 40 }),
      fc.integer({ min: 1, max: 5 }),
      (sequence, capacity) => {
        const { cache, service } = harness({ capacity })
        const seen = []
        for (const index of sequence) {
          service.metaOf(`s${index}`, PARENT)
          seen.push(`s${index}`)
          assert.ok(cache.size() <= capacity)
        }

        const retained = new Set()
        for (let index = seen.length - 1; index >= 0 && retained.size < capacity; index -= 1) {
          retained.add(seen[index])
        }

        // 남아 있어야 할 키는 원본을 다시 부르지 않는다.
        for (const specifier of retained) {
          service.calls.length = 0
          service.metaOf(specifier, PARENT)
          assert.deepEqual(service.calls, [])
        }
        // 버려졌어야 할 키는 반드시 원본을 다시 부른다.
        for (const specifier of new Set(seen)) {
          if (retained.has(specifier)) continue
          service.calls.length = 0
          service.metaOf(specifier, PARENT)
          assert.deepEqual(service.calls, [`${PARENT}|${specifier}`])
        }
      }
    ),
    { numRuns: 150 }
  )
})

await test('임의의 JSON 값은 캐시를 거쳐도 JSON 표현이 같고 두 번째 읽기는 원본을 부르지 않는다', () => {
  fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      const { service } = harness()
      service.values.set(`${PARENT}|a`, value)

      const first = service.metaOf('a', PARENT)
      const second = service.metaOf('a', PARENT)

      assert.equal(JSON.stringify(second), JSON.stringify(first))
      assert.equal(JSON.stringify(first), JSON.stringify(value))
      assert.equal(service.calls.length, 1)
    }),
    { numRuns: 150 }
  )
})

await test('적중이 돌려준 값을 고쳐도 다음 적중은 캐시된 원래 값을 준다', () => {
  fc.assert(
    fc.property(fc.dictionary(fc.string({ minLength: 1 }), fc.jsonValue()), (value) => {
      const { service } = harness()
      service.values.set(`${PARENT}|a`, value)
      service.metaOf('a', PARENT)

      const hit = service.metaOf('a', PARENT)
      if (typeof hit === 'object' && hit !== null) {
        for (const key of Object.keys(hit)) Reflect.set(hit, key, 'mutated')
      }
      const again = service.metaOf('a', PARENT)

      assert.equal(JSON.stringify(again), JSON.stringify(value))
      assert.equal(service.calls.length, 1)
    }),
    { numRuns: 100 }
  )
})

await test('NUL이 없는 서로 다른 키 쌍은 서로 다른 캐시 항목으로 남는다', () => {
  const noNul = fc.string().filter((value) => !value.includes('\u0000'))
  fc.assert(
    fc.property(fc.tuple(noNul, noNul), fc.tuple(noNul, noNul), (first, second) => {
      fc.pre(first[0] !== second[0] || first[1] !== second[1])
      const { service } = harness()
      service.values.set(`${first[0]}|${first[1]}`, { title: 'first' })
      service.values.set(`${second[0]}|${second[1]}`, { title: 'second' })

      assert.deepEqual(service.metaOf(first[1], first[0]), { title: 'first' })
      assert.deepEqual(service.metaOf(second[1], second[0]), { title: 'second' })
    }),
    { numRuns: 100 }
  )
})

await test(
  '키 구분자 NUL이 인자에 들어가면 서로 다른 키 쌍이 같은 캐시 항목으로 합쳐진다',
  { todo: '반례: parentURL "a" + specifier "b\\0c"와 parentURL "a\\0b" + specifier "c"가 같은 키다' },
  () => {
    const { service } = harness()
    service.values.set(`a|b\u0000c`, { title: 'first' })
    service.values.set(`a\u0000b|c`, { title: 'second' })

    assert.deepEqual(service.metaOf('b\u0000c', 'a'), { title: 'first' })
    assert.deepEqual(service.metaOf('c', 'a\u0000b'), { title: 'second' })
  }
)
