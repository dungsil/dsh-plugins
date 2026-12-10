import assert from 'node:assert/strict'
import test from 'node:test'
import { checkLocaleSet, checkMarket } from '../src/locales.mjs'

const messages = (title, extra = {}) => ({ meta: { title }, ...extra })

await test('en, ko, zh의 키가 같으면 통과시킨다', () => {
  const locales = { en: messages('A'), ko: messages('가'), zh: messages('甲'), ja: messages('ア') }
  assert.deepEqual(checkLocaleSet('locale', locales), [])
})

await test('필수 로케일 파일이 없으면 거부한다', () => {
  const violations = checkLocaleSet('locale', { en: messages('A'), ko: messages('가') })
  assert.deepEqual(
    violations.map(({ file }) => file),
    ['locale/zh.json']
  )
})

await test('필수 로케일에 빠진 키와 en에 없는 키와 빈 번역문을 거부한다', () => {
  const violations = checkLocaleSet('locale', {
    en: messages('A', { ui: { save: 'Save' } }),
    ko: messages('가'),
    zh: messages('', { ui: { save: '保存', extra: '多' } }),
  })
  const text = violations.map(({ file, message }) => `${file}: ${message}`).join('\n')
  assert.match(text, /ko\.json: en에 있는 키가 없습니다: ui\.save/u)
  assert.match(text, /zh\.json: 번역문이 비어 있거나.*meta\.title/u)
  assert.match(text, /zh\.json: en에 없는 키가 있습니다: ui\.extra/u)
})

await test('추가 로케일은 en이 선언한 최상위 namespace 안에서만 여분 키를 거부한다', () => {
  const base = { en: messages('A'), ko: messages('가'), zh: messages('甲') }
  assert.deepEqual(checkLocaleSet('locale', { ...base, de: messages('B', { ui: { nav: 'Nav' } }) }), [])
  const violations = checkLocaleSet('locale', { ...base, de: { meta: { title: 'B', subtitle: 'C' } } })
  assert.match(violations[0].message, /meta\.subtitle/u)
})

await test('market 제목과 설명에 en, ko, zh 번역이 없으면 거부한다', () => {
  const full = { en: 'A', ko: '가', zh: '甲' }
  assert.deepEqual(checkMarket('package.json', { market: { title: full, description: full } }), [])
  assert.deepEqual(checkMarket('package.json', { market: false }), [])
  assert.deepEqual(checkMarket('package.json', {}), [])
  const violations = checkMarket('package.json', { market: { title: { en: 'A', ko: '가' }, description: 'A' } })
  assert.equal(violations.length, 2)
  assert.match(violations[0].message, /market\.title에 zh/u)
})

await test('market가 null이거나 객체가 아니면 예외 없이 거부한다', () => {
  assert.equal(checkMarket('package.json', { market: null }).length, 1)
  assert.equal(checkMarket('package.json', { market: 'A' }).length, 1)
})
