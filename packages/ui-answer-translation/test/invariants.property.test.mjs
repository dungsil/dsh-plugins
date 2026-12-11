import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { copy } from '../src/copy.ts'
import { isForeign } from '../src/language.ts'
import { restore } from '../src/paragraphs.ts'
import { TranslationRequests } from '../src/requests.ts'

const hangul = fc
  .array(fc.stringMatching(/^[\uAC00-\uD7A3]{1,5}$/), { minLength: 2, maxLength: 4 })
  .map((words) => words.join(' '))
const placeholder = /⟦\s*(\d+)\s*⟧/g

await test('restore는 어떤 번역문에서도 보존 요소 자리표시자를 빠짐없이 한 번씩만 돌려준다', () => {
  fc.assert(
    fc.property(fc.string(), fc.nat({ max: 8 }), (translated, count) => {
      const parts = restore(translated, count)
      const indexes = parts.filter((part) => typeof part === 'number')
      assert.deepEqual(
        indexes,
        [...indexes].sort((a, b) => a - b)
      )
      assert.deepEqual(
        indexes,
        Array.from({ length: count }, (_, index) => index)
      )
      // A valid placeholder is always consumed, so it never stays in the text pieces.
      for (const part of parts) {
        if (typeof part !== 'string') continue
        for (const match of part.matchAll(placeholder)) assert.ok(Number(match[1]) >= count)
      }
    }),
    { numRuns: 200 }
  )
})

await test('restore는 보존 요소가 없으면 번역문을 그대로 돌려준다', () => {
  fc.assert(
    fc.property(fc.string(), (translated) => {
      assert.deepEqual(restore(translated, 0), translated === '' ? [] : [translated])
    }),
    { numRuns: 100 }
  )
})

await test('isForeign은 어떤 입력에도 예외 없이 답하고 한 글자 문단은 외국어로 보지 않는다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), fc.string({ maxLength: 1 }), (text, target, single) => {
      assert.equal(typeof isForeign(text, target), 'boolean')
      assert.equal(isForeign(single, target), false)
      assert.equal(isForeign(text, target), isForeign(text, target))
    }),
    { numRuns: 200 }
  )
})

await test('isForeign은 대상 언어의 문자 체계로만 쓰인 문단을 외국어로 보지 않는다', () => {
  fc.assert(
    fc.property(hangul, (text) => {
      assert.equal(isForeign(text, 'ko'), false)
      assert.equal(isForeign(text, 'ko-KR'), false)
      assert.equal(isForeign(text, 'ko_KR'), false)
    }),
    { numRuns: 100 }
  )
  fc.assert(
    fc.property(fc.stringMatching(/^[\u4E00-\u9FFF]{4,20}$/), (text) => {
      assert.equal(isForeign(text, 'zh'), false)
    }),
    { numRuns: 100 }
  )
  fc.assert(
    // Assigned Hiragana/Katakana letters only: U+3040 is unassigned and U+30FB-30FC are Common script.
    fc.property(fc.stringMatching(/^[\u3041-\u3096\u30A1-\u30FA\u4E00-\u9FFF]{2,20}$/), (text) => {
      fc.pre(/[\u3041-\u3096\u30A1-\u30FA]/.test(text))
      assert.equal(isForeign(text, 'ja'), false)
    }),
    { numRuns: 100 }
  )
})

await test('isForeign은 대상 언어의 문자 체계와 다른 문단을 외국어로 본다', () => {
  fc.assert(
    fc.property(hangul, (text) => {
      assert.equal(isForeign(text, 'en'), true)
      assert.equal(isForeign(text, 'ru'), true)
    }),
    { numRuns: 100 }
  )
})

await test('copy의 모든 언어는 영어와 같은 키와 자리표시자를 가지고 provider 자리표시자는 하나뿐이다', () => {
  const keys = Object.keys(copy.en).sort()
  const placeholders = (text) =>
    [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort((a, b) => a.localeCompare(b))
  for (const [language, words] of Object.entries(copy)) {
    assert.deepEqual(Object.keys(words).sort(), keys, language)
    for (const key of keys) {
      assert.ok(words[key].trim().length > 0, `${language}.${key}`)
      assert.deepEqual(placeholders(words[key]), placeholders(copy.en[key]), `${language}.${key}`)
      const replaced = words[key].replaceAll('{provider}', 'Provider')
      assert.ok(!replaced.includes('{provider}'), `${language}.${key}`)
    }
  }
})

const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

await test('TranslationRequests는 같은 키에 동시에 하나의 요청만 보낸다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.integer({ min: 1, max: 5 }), async (key, presses) => {
      const runs = []
      const requests = new TranslationRequests((requested, signal) => {
        runs.push(requested)
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      })
      for (let press = 0; press < presses; press++) requests.request(key)
      assert.deepEqual(runs, [key])
      requests.dispose()
    }),
    { numRuns: 30 }
  )
})

await test('TranslationRequests는 보유 해제를 여러 번 불러도 완료된 번역을 지우지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.integer({ min: 0, max: 3 }), async (key, repeats) => {
      const pending = deferred()
      const requests = new TranslationRequests(() => pending.promise)
      const release = requests.retain(key)
      requests.request(key)
      pending.resolve('번역')
      await pending.promise
      await Promise.resolve()
      for (let repeat = 0; repeat < repeats; repeat++) release()
      assert.deepEqual(requests.status(key), { state: 'done', text: '번역' })
      requests.dispose()
    }),
    { numRuns: 30 }
  )
})

await test('TranslationRequests는 실패한 번역을 보유자가 없어지면 잊고 다시 요청할 수 있다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.integer({ min: 1, max: 3 }), async (key, retries) => {
      const pending = []
      const requests = new TranslationRequests(() => {
        const next = deferred()
        pending.push(next)
        return next.promise
      })
      const release = requests.retain(key)
      requests.request(key)
      pending[0].reject(new Error('failed'))
      await pending[0].promise.catch(() => {})
      await Promise.resolve()
      assert.equal(requests.status(key).state, 'failed')
      release()
      assert.equal(requests.status(key).state, 'idle')
      for (let retry = 0; retry < retries; retry++) requests.request(key)
      assert.equal(pending.length, 2)
      requests.dispose()
    }),
    { numRuns: 30 }
  )
})

await test('TranslationRequests는 한도를 넘으면 최근에 완료된 번역만 남긴다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.uniqueArray(fc.string({ minLength: 1 }), { minLength: 1, maxLength: 8 }), async (keys) => {
      const requests = new TranslationRequests(async () => 'ok', 2)
      for (const key of keys) {
        requests.request(key)
        await Promise.resolve()
        await Promise.resolve()
      }
      const done = keys.filter((key) => requests.status(key).state === 'done')
      assert.deepEqual(done, keys.slice(-2))
      requests.dispose()
    }),
    { numRuns: 30 }
  )
})

await test('TranslationRequests는 해제하면 대기 중인 요청을 중단하고 새 요청을 받지 않는다', async () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), (key, other) => {
      const signals = []
      const requests = new TranslationRequests((_, signal) => {
        signals.push(signal)
        return new Promise(() => {})
      })
      requests.request(key)
      requests.dispose()
      assert.equal(signals[0].aborted, true)
      requests.request(other)
      assert.equal(signals.length, 1)
    }),
    { numRuns: 50 }
  )
})
