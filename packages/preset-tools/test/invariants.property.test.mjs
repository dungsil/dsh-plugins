import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const manifest = JSON.parse(await read('../package.json'))

await test('모든 로케일은 영어와 같은 키를 유지하고 마켓 메타데이터와 일치한다', async () => {
  const files = (await readdir(new URL('../locale/', import.meta.url))).filter((file) => file.endsWith('.json')).sort()
  assert.deepEqual(
    files,
    Object.keys(manifest.market.title)
      .map((language) => `${language}.json`)
      .sort()
  )
  const english = JSON.parse(await read('../locale/en.json'))
  for (const file of files) {
    const language = file.slice(0, -'.json'.length)
    const locale = JSON.parse(await read(`../locale/${file}`))
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(english).sort(), file)
    assert.deepEqual(Object.keys(locale.meta).sort(), Object.keys(english.meta).sort(), file)
    assert.ok(
      Object.values(locale.meta).every((value) => typeof value === 'string' && value.trim()),
      file
    )
    assert.equal(locale.meta.title, manifest.market.title[language], file)
    assert.equal(locale.meta.description, manifest.market.description[language], file)
  }
})
