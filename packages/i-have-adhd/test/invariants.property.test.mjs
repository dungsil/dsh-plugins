import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

await test('아홉 로케일 메타데이터는 같은 키 구조와 비어 있지 않은 문구를 가진다', async () => {
  const dir = new URL('../locale/', import.meta.url)
  const files = (await readdir(dir)).filter((file) => file.endsWith('.json')).sort()
  assert.equal(files.length, 9)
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
