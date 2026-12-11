import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import fc from 'fast-check'
import { isDiffNote } from '../src/protocol.ts'

const PATH_LIMIT = 4096
const TEXT_LIMIT = 20_000
const NOTE_LIMIT = 2000

const valid = (overrides = {}) => ({
  path: 'src/example.ts',
  old_text: 'before',
  new_text: 'after',
  note: 'why',
  ...overrides,
})

await test('임의의 입력에서 예외 없이 수용 여부만 판정한다', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      assert.equal(typeof isDiffNote(value), 'boolean')
    }),
    { numRuns: 300 }
  )
})

await test('수용한 값은 길이 상한과 비어 있지 않은 경로와 근거, 다른 전후 조각을 만족한다', () => {
  fc.assert(
    fc.property(
      fc.record({
        path: fc.string(),
        old_text: fc.string(),
        new_text: fc.string(),
        note: fc.string(),
      }),
      (value) => {
        if (!isDiffNote(value)) return
        assert.ok(value.path.trim() !== '')
        assert.ok(value.path.length <= PATH_LIMIT)
        assert.doesNotMatch(value.path, /[\r\n\0]/u)
        assert.ok(value.old_text.length <= TEXT_LIMIT)
        assert.ok(value.new_text.length <= TEXT_LIMIT)
        assert.notEqual(value.old_text, value.new_text)
        assert.ok(value.note.trim() !== '')
        assert.ok(value.note.length <= NOTE_LIMIT)
      }
    ),
    { numRuns: 300 }
  )
})

await test('길이 상한은 경계에서 정확히 수용하고 한 글자 초과는 거부한다', () => {
  fc.assert(
    fc.property(fc.constantFrom('path', 'old_text', 'new_text', 'note'), fc.boolean(), (field, atLimit) => {
      const limit = { path: PATH_LIMIT, old_text: TEXT_LIMIT, new_text: TEXT_LIMIT, note: NOTE_LIMIT }[field]
      const value = valid({ [field]: 'x'.repeat(atLimit ? limit : limit + 1) })
      assert.equal(isDiffNote(value), atLimit)
    }),
    { numRuns: 100 }
  )
})

const locales = (await readdir(new URL('../locale/', import.meta.url))).filter((file) => file.endsWith('.json')).sort()
const english = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'))

await test('모든 로케일은 영어와 같은 키 구조와 비어 있지 않은 번역을 유지한다', async () => {
  const keys = (value) => Object.keys(value).sort()
  for (const file of locales) {
    const locale = JSON.parse(await readFile(new URL(`../locale/${file}`, import.meta.url), 'utf8'))
    assert.deepEqual(keys(locale), keys(english), file)
    assert.deepEqual(keys(locale.meta), keys(english.meta), file)
    assert.deepEqual(keys(locale.ui), keys(english.ui), file)
    for (const value of [...Object.values(locale.meta), ...Object.values(locale.ui)])
      assert.ok(typeof value === 'string' && value.trim(), `${file}: empty translation`)
    for (const key of ['expand', 'expandAria']) assert.ok(locale.ui[key].includes('{count}'), `${file}: ${key}`)
  }
})
