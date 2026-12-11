import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { matchesTargetLanguage } from '../src/language.ts'

const letters = (text) => text.match(/\p{L}/gu)?.length ?? 0

await test('임의의 문자열 입력에서도 matchesTargetLanguage는 던지지 않는다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), (text, language) => {
      matchesTargetLanguage(text, language)
    }),
    { numRuns: 200 }
  )
})

await test('글자가 10개 미만인 원문은 어떤 언어에도 일치하지 않는다', () => {
  fc.assert(
    fc.property(fc.stringMatching(/^[\p{N}\p{P}\p{S}\p{Z}\s]{0,60}$/u), fc.string(), (text, language) => {
      assert.equal(letters(text), 0)
      assert.equal(matchesTargetLanguage(text, language), false)
    }),
    { numRuns: 100 }
  )
})

await test('문자 체계나 중국어 지역이 지정된 대상 언어는 일치 판정을 하지 않는다', () => {
  fc.assert(
    fc.property(fc.string(), fc.constantFrom('zh-CN', 'zh-TW', 'zh-Hant', 'sr-Latn', 'ja-Jpan'), (text, language) => {
      assert.equal(matchesTargetLanguage(text, language), false)
    }),
    { numRuns: 100 }
  )
})

await test('서로 다른 주 언어 두 개가 같은 원문에 동시에 일치하지 않는다', () => {
  const languages = ['ko', 'en', 'ja', 'zh', 'fr', 'de', 'es', 'ru', 'pt']
  fc.assert(
    fc.property(fc.string(), fc.constantFrom(...languages), fc.constantFrom(...languages), (text, first, second) => {
      fc.pre(first !== second)
      assert.equal(matchesTargetLanguage(text, first) && matchesTargetLanguage(text, second), false)
    }),
    { numRuns: 150 }
  )
})

await test('일치 판정이 참이면 대상 언어는 문자 체계가 없고 원문은 글자가 10개 이상이다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), (text, language) => {
      if (!matchesTargetLanguage(text, language)) return
      let target
      try {
        target = new Intl.Locale(language.replaceAll('_', '-'))
      } catch {
        assert.fail(`일치했는데 해석할 수 없는 언어다: ${language}`)
      }
      assert.equal(target.script, undefined)
      assert.ok(letters(text) >= 10)
    }),
    { numRuns: 150 }
  )
})

await test('한국어 원문은 한국어 대상과만 일치한다', () => {
  const text = '안녕하세요 오늘은 날씨가 정말 좋네요'
  assert.equal(matchesTargetLanguage(text, 'ko'), true)
  assert.equal(matchesTargetLanguage(text, 'en'), false)
})
