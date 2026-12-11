import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import fc from 'fast-check'

const directory = new URL('../locale/', import.meta.url)
const resources = new Map(
  await Promise.all(
    (await readdir(directory))
      .filter((file) => file.endsWith('.json'))
      .map(async (file) => [file.slice(0, -5), JSON.parse(await readFile(new URL(file, directory), 'utf8'))])
  )
)
const languages = [...resources.keys()]
// en/ko/zh UI 문구는 client.tsx에 인라인되어 있어 JSON에는 meta만 있다.
const translated = languages.filter((language) => resources.get(language).ui !== undefined)

await test('모든 로케일 메타데이터와 번역된 UI는 같은 키와 자리표시자를 제공하고 비어 있지 않다', () => {
  assert.ok(translated.length >= 2)
  const referenceMeta = Object.keys(resources.get('en').meta).sort()
  const referenceUi = resources.get(translated[0]).ui
  const placeholders = (value) => (value.match(/\{[^}]+\}/g) ?? []).sort()
  fc.assert(
    fc.property(fc.constantFrom(...languages), fc.constantFrom(...Object.keys(referenceUi)), (language, key) => {
      const resource = resources.get(language)
      assert.deepEqual(Object.keys(resource.meta).sort(), referenceMeta)
      for (const value of Object.values(resource.meta)) {
        assert.equal(typeof value, 'string')
        assert.ok(value.trim())
      }
      if (resource.ui === undefined) return
      assert.deepEqual(Object.keys(resource.ui).sort(), Object.keys(referenceUi).sort())
      assert.equal(typeof resource.ui[key], 'string')
      assert.ok(resource.ui[key].trim())
      assert.deepEqual(placeholders(resource.ui[key]), placeholders(referenceUi[key]))
    }),
    { numRuns: 200 }
  )
})
