import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SkillRegistry, { isModelInvocable, isUserInvocable } from '@deepseek-ai/dsh-skill'
import * as plugin from '../dist/index.js'

const root = new URL('../', import.meta.url)
const read = async (path) => readFile(new URL(path, root), 'utf8')
const frontmatter = (text) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  assert.ok(match, 'frontmatter')
  return Object.fromEntries(
    match[1]
      .split(/\r?\n/u)
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf(':')
        assert.ok(index > 0, line)
        return [
          line.slice(0, index).trim(),
          line
            .slice(index + 1)
            .trim()
            .replace(/^"(.*)"$/u, '$1'),
        ]
      })
  )
}
const skillDirectories = (await readdir(new URL('skills/', root), { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()

await test('모든 스킬의 frontmatter 이름은 디렉터리와 같고 설명이 비어 있지 않다', async () => {
  assert.ok(skillDirectories.length > 0)
  for (const name of skillDirectories) {
    const meta = frontmatter(await read(`skills/${name}/SKILL.md`))
    assert.equal(meta.name, name)
    assert.ok(meta.description?.trim(), name)
    if ('disable-model-invocation' in meta) assert.match(meta['disable-model-invocation'], /^(true|false)$/u, name)
  }
})

await test('등록된 카탈로그는 디렉터리와 일대일이며 모델 호출 가능 여부는 frontmatter와 일치한다', async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(plugin)
  const catalog = (await ctx.skills.list()).filter((skill) => skill.provider === 'dungsil-pstack')
  assert.deepEqual(catalog.map((skill) => skill.name).sort(), skillDirectories)
  for (const summary of catalog) {
    const meta = frontmatter(await read(`skills/${summary.name}/SKILL.md`))
    assert.equal(isModelInvocable(summary), meta['disable-model-invocation'] !== 'true', summary.name)
    assert.equal(isUserInvocable(summary), true, summary.name)
  }
})

await test('모든 로케일은 영어와 같은 키를 유지하고 마켓 메타데이터와 일치한다', async () => {
  const manifest = JSON.parse(await read('package.json'))
  const english = JSON.parse(await read('locale/en.json'))
  const files = (await readdir(new URL('locale/', root))).filter((file) => file.endsWith('.json')).sort()
  assert.deepEqual(
    files,
    Object.keys(manifest.market.title)
      .map((language) => `${language}.json`)
      .sort()
  )
  for (const file of files) {
    const language = file.slice(0, -'.json'.length)
    const locale = JSON.parse(await read(`locale/${file}`))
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
