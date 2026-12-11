import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

import fc from 'fast-check'

import dictionary from '../src/plugin-metadata.json' with { type: 'json' }
import { installPluginMetadataTranslation } from '../src/plugin-metadata.ts'

/** 설치 함수가 요구하는 최소 로케일 서비스 대역이다. */
const fakeLocale = (active, resolveText) => ({
  active,
  getLocale: () => ({ active }),
  resolveText,
})

const baseResolve = (text) => (typeof text === 'string' ? text : (text.ko ?? text.en))

const packageTextArb = fc.oneof(
  fc.string(),
  fc.record(
    {
      en: fc.string(),
      ko: fc.option(fc.string(), { nil: undefined }),
      zh: fc.option(fc.string(), { nil: undefined }),
    },
    { requiredKeys: ['en'] }
  )
)

await test('임의의 패키지 텍스트에서도 설치된 해석기는 던지지 않는다', () => {
  const locale = fakeLocale('ko', baseResolve)
  installPluginMetadataTranslation(locale)
  fc.assert(
    fc.property(packageTextArb, (text) => {
      locale.resolveText(text)
    }),
    { numRuns: 200 }
  )
})

await test('한국어가 활성이 아니면 기존 해석 결과를 그대로 돌려준다', () => {
  fc.assert(
    fc.property(fc.constantFrom('en', 'zh', 'ja', 'de', 'fr', ''), packageTextArb, (active, text) => {
      const locale = fakeLocale(active, baseResolve)
      installPluginMetadataTranslation(locale)
      assert.equal(locale.resolveText(text), baseResolve(text))
    }),
    { numRuns: 150 }
  )
})

await test('텍스트 맵이 직접 가진 한국어 번역은 항상 사전보다 우선한다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), fc.option(fc.string(), { nil: undefined }), (en, ko, zh) => {
      const locale = fakeLocale('ko', baseResolve)
      installPluginMetadataTranslation(locale)
      assert.equal(locale.resolveText({ en, ko, zh }), ko)
    }),
    { numRuns: 100 }
  )
})

await test('공백 없는 문자열은 사전에 같은 키가 있어도 그대로 위임한다', () => {
  fc.assert(
    fc.property(fc.constantFrom(...Object.keys(dictionary).filter((key) => !key.includes(' '))), (key) => {
      const locale = fakeLocale('ko', baseResolve)
      installPluginMetadataTranslation(locale)
      assert.equal(locale.resolveText(key), key)
    }),
    { numRuns: 50 }
  )
})

await test('사전에 있는 문장 키는 한국어가 활성일 때만 사전 값으로 번역한다', () => {
  const keys = Object.keys(dictionary).filter((key) => key.includes(' '))
  fc.assert(
    fc.property(fc.constantFrom(...keys), (key) => {
      const korean = fakeLocale('ko', baseResolve)
      installPluginMetadataTranslation(korean)
      assert.equal(korean.resolveText(key), dictionary[key])

      const english = fakeLocale('en', baseResolve)
      installPluginMetadataTranslation(english)
      assert.equal(english.resolveText(key), key)
    }),
    { numRuns: 50 }
  )
})

await test('해제하면 원래 해석기를 복원하고 다른 주체가 덮어쓴 해석기는 건드리지 않는다', () => {
  const original = baseResolve
  const locale = fakeLocale('ko', original)
  const dispose = installPluginMetadataTranslation(locale)
  const translatedKey = Object.keys(dictionary).find((key) => key.includes(' '))
  assert.equal(locale.resolveText(translatedKey), dictionary[translatedKey])
  dispose()
  assert.equal(locale.resolveText(translatedKey), translatedKey)

  const overwritten = () => 'other plugin'
  const second = fakeLocale('ko', original)
  const disposeSecond = installPluginMetadataTranslation(second)
  second.resolveText = overwritten
  disposeSecond()
  assert.equal(second.resolveText, overwritten)
})

await test('모든 로케일 메타데이터는 마켓 언어와 일치하고 같은 키 구조와 비어 있지 않은 문구를 가진다', async () => {
  const dir = new URL('../locale/', import.meta.url)
  const files = (await readdir(dir)).filter((file) => file.endsWith('.json')).sort()
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.deepEqual(
    files,
    Object.keys(manifest.market.title)
      .map((language) => `${language}.json`)
      .sort()
  )
  const shape = (value) =>
    Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        typeof item === 'object' && item !== null ? shape(item) : typeof item,
      ])
    )
  const english = JSON.parse(await readFile(new URL('en.json', dir), 'utf8'))
  for (const file of files) {
    const data = JSON.parse(await readFile(new URL(file, dir), 'utf8'))
    assert.deepEqual(shape(data), shape(english), file)
    assert.ok(data.meta.title.trim(), file)
    assert.ok(data.meta.description.trim(), file)
  }
})
