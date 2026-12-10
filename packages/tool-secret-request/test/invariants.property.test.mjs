import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const english = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'))
const locales = (await readdir(new URL('../locale/', import.meta.url))).filter((file) => file.endsWith('.json')).sort()
const statuses = ['saved', 'declined', 'cancelled', 'timed_out', 'unavailable']

await test('모든 로케일은 상태 문구를 포함해 영어와 같은 키와 비어 있지 않은 번역을 유지한다', async () => {
  for (const file of locales) {
    const locale = JSON.parse(await readFile(new URL(`../locale/${file}`, import.meta.url), 'utf8'))
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(english).sort(), file)
    for (const section of ['meta', 'ui']) {
      assert.deepEqual(Object.keys(locale[section]).sort(), Object.keys(english[section]).sort(), `${file}: ${section}`)
      assert.ok(
        Object.values(locale[section]).every((value) => typeof value === 'string' && value.trim()),
        file
      )
    }
    for (const status of statuses) assert.ok(locale.ui[status].trim(), `${file}: ${status}`)
  }
})
