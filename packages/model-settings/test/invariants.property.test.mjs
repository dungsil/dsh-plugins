import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import fc from 'fast-check'
import { boot, initProfile, readProfilePatches } from '@deepseek-ai/dsh-app-boot'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import ConfigEditor from '@deepseek-ai/dsh-config-editor'
import { LocalCredentialProvider } from '@deepseek-ai/dsh-credentials-local'
import Llm, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import * as plugin from '../dist/index.js'

const owner = { principal: { kind: 'owner' }, interactions: 'answer' }
const text = { en: 'Summary', ko: '요약', zh: '摘要' }
const sha256 = /^[0-9a-f]{64}$/u

async function fixture(t, { titleFailed = false } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'model-invariants-'))
  const dir = join(home, 'profiles', 'web')
  initProfile(dir, ['test-bundle'])
  const bundle = join(dir, 'node_modules', 'test-bundle')
  await mkdir(bundle, { recursive: true })
  await writeFile(join(home, 'package.json'), '{"name":"test-installation"}')
  await writeFile(
    join(bundle, 'package.json'),
    JSON.stringify({ name: 'test-bundle', version: '1.0.0', dsh: { bundle: { patch: 'cordis.patch.yml' } } })
  )
  await writeFile(
    join(bundle, 'cordis.patch.yml'),
    JSON.stringify([
      {
        insert: [
          { id: 'editor', name: 'cordis:editor' },
          ...(titleFailed ? [{ id: 'title', name: '@deepseek-ai/dsh-session-title-all-prompts-llm' }] : []),
          { id: 'service', name: '@dungsil/dsh-plugin-model-settings', config: { unrelated: 'keep' } },
          ...['summary-a', 'summary-b'].map((id) => ({ id, name: '@example/summary', config: { untouched: id } })),
        ],
      },
    ])
  )
  await writeFile(join(dir, 'cordis.yml'), '[]')
  const profile = {
    name: 'web',
    startedBundles: ['test-bundle'],
    dir,
    patchPath: join(dir, 'cordis.patch.yml'),
    installAnchor: join(home, 'package.json'),
    cwd: home,
    home,
    overlayPaths: [],
    telemetryDisabledEnv: '',
  }
  class Adapter extends LlmAdapter {
    async listModels(provider) {
      return [{ provider, id: 'small', name: 'Small' }]
    }
    async resolveModel(provider, model) {
      if (model === 'missing') throw new Error('missing')
      return {
        provider,
        id: model,
        name: model,
        reasoning: {
          efforts: [
            { id: 'low', name: 'Low' },
            { id: 'high', name: 'High' },
          ],
        },
      }
    }
    async *stream() {}
  }
  const definition = {
    key: 'summarize',
    label: text,
    description: text,
    automaticReasoningLabel: text,
    read: (config) => config.summarySettings ?? { selection: { mode: 'auxiliary' }, instructions: null },
    write: (config, settings) => ({ ...config, summarySettings: settings }),
    defaultInstructions: (config) => `Summarize ${config.untouched}.`,
  }
  const consumer = {
    apply(ctx) {
      ctx.inject(['dungsilModelSettings'], (bridge) => {
        const registration = bridge.dungsilModelSettings.register(ctx, definition)
        bridge.effect(() => () => registration.dispose())
      })
    },
  }
  let ctx
  t.after(async () => {
    await ctx?.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  })
  ctx = await boot('dsh', join(dir, 'cordis.yml'), readProfilePatches('dsh', profile), async (root) => {
    root.provide('profileContext', profile)
    root.loader.builtins.editor = ConfigEditor
    root.loader.internal = {
      version: 'v2',
      import: async (name) => {
        if (name === '@dungsil/dsh-plugin-model-settings') return plugin
        if (name === '@example/summary') return consumer
        if (name === '@deepseek-ai/dsh-session-title-all-prompts-llm')
          return {
            apply() {
              throw new Error('title provider startup failure')
            },
          }
        throw new Error(name)
      },
    }
    await root.plugin(LocalCredentialProvider, { path: join(home, 'credentials.yaml'), watch: false })
    await root.plugin(Connection)
    await root.plugin(Llm)
    root.llm.registerAdapter(['chat', 'aux'], new Adapter())
  })
  const handler = ctx.connection.createSharedFetchHandler('/api')
  const rpc = async (endpoint, payload = {}, v2 = true) => {
    const method = v2 ? `dungsil-model-settings/v2/${endpoint}` : `dungsil-model-settings/${endpoint}`
    const response = await handler.fetch(
      new Request(`http://localhost/api/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId: 'test', method, payload }),
      }),
      owner
    )
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const task = async (entryId) => {
    const view = await rpc('describe')
    assert.equal(view.ok, true)
    return view.value.tasks.find((task) => task.owner.entryId === entryId)
  }
  return { rpc, task }
}

const validRoute = fc.record({ provider: fc.constantFrom('chat', 'aux'), model: fc.constantFrom('small', 'missing') })
const selectionArbitrary = fc.oneof(
  fc.jsonValue(),
  fc.constant({ mode: 'conversation' }),
  fc.constant({ mode: 'auxiliary' }),
  fc.record({
    mode: fc.constant('model'),
    route: validRoute,
    reasoningEffort: fc.constantFrom(null, 'low', 'high', 'invalid', 5),
  })
)

await test('describe는 정렬된 고유 작업과 sha256 revision을 돌려주고 반복 조회에 안정적이다', async (t) => {
  const h = await fixture(t)
  const first = await h.rpc('describe')
  assert.equal(first.ok, true)
  const tasks = first.value.tasks
  assert.equal(new Set(tasks.map((task) => task.id)).size, tasks.length)
  for (const task of tasks) {
    assert.match(task.revision, sha256)
    assert.equal(typeof task.instructions, 'string')
    assert.equal(typeof task.defaultInstructions, 'string')
  }
  const sorted = [...tasks].sort(
    (a, b) =>
      a.owner.packageName.localeCompare(b.owner.packageName) ||
      a.owner.entryId.localeCompare(b.owner.entryId) ||
      a.key.localeCompare(b.key)
  )
  assert.deepEqual(tasks, sorted)
  const second = await h.rpc('describe')
  assert.deepEqual(
    second.value.tasks.map((task) => [task.id, task.revision]),
    tasks.map((task) => [task.id, task.revision])
  )
  // 레거시 응답은 v2 선택을 손실 없이 표현한다.
  const legacy = await h.rpc('describe', {}, false)
  assert.equal(legacy.ok, true)
  for (const target of [legacy.value.auxiliary, legacy.value.target, legacy.value.worktree, legacy.value.yoonmoon]) {
    if (!target) continue
    assert.equal(typeof target.id, 'string')
    assert.match(target.revision, sha256)
    assert.equal(typeof target.instructions, 'string')
    assert.equal(typeof target.defaultInstructions, 'string')
    if (target.route !== null) assert.equal(target.useAuxiliary, false)
    if (target.useAuxiliary === true) assert.equal(target.route, null)
  }
})

await test('임의의 선택 값은 거부되거나 정규화된 선택으로만 저장된다', async (t) => {
  const h = await fixture(t)
  await fc.assert(
    fc.asyncProperty(selectionArbitrary, async (selection) => {
      const before = await h.task('summary-a')
      const result = await h.rpc('save', { id: before.id, revision: before.revision, selection })
      if (!result.ok) {
        assert.ok(
          ['invalid', 'unavailable', 'model_unavailable', 'reasoning_unavailable', 'conflict'].includes(
            result.error.code
          ),
          result.error.code
        )
        // 실패한 저장은 revision을 바꾸지 않는다.
        assert.equal((await h.task('summary-a')).revision, before.revision)
        return
      }
      const value = result.value.selection
      if (value.mode === 'conversation' || value.mode === 'auxiliary') {
        assert.deepEqual(Object.keys(value), ['mode'])
      } else {
        assert.equal(value.mode, 'model')
        assert.equal(typeof value.route.provider, 'string')
        assert.ok(value.route.provider.trim())
        assert.equal(typeof value.route.model, 'string')
        assert.ok(value.route.model.trim())
        assert.ok(
          value.reasoningEffort === null || (typeof value.reasoningEffort === 'string' && value.reasoningEffort.trim())
        )
        // 유효한 입력의 경로는 그대로 왕복한다.
        if (typeof selection === 'object' && selection !== null && selection.mode === 'model') {
          assert.deepEqual({ ...value.route }, { ...selection.route })
          assert.equal(value.reasoningEffort, selection.reasoningEffort ?? null)
        }
      }
      assert.deepEqual((await h.task('summary-a')).selection, value)
    }),
    { numRuns: 25 }
  )
})

await test('임의의 지침 문자열은 다듬어 저장되고 빈 값이나 기본값과 같으면 기본값으로 돌아간다', async (t) => {
  const h = await fixture(t)
  await fc.assert(
    fc.asyncProperty(fc.string(), async (instructions) => {
      const before = await h.task('summary-a')
      const result = await h.rpc('instructions', { id: before.id, revision: before.revision, instructions })
      assert.equal(result.ok, true, JSON.stringify(result))
      const trimmed = instructions.trim()
      const expected = trimmed && trimmed !== before.defaultInstructions ? trimmed : before.defaultInstructions
      assert.equal(result.value.instructions, expected)
      const after = await h.task('summary-a')
      assert.equal(after.instructions, expected)
      assert.match(after.revision, sha256)
    }),
    { numRuns: 25 }
  )
})

await test('오래된 revision으로 저장하면 충돌로 거부하고 설정을 바꾸지 않는다', async (t) => {
  const h = await fixture(t)
  const before = await h.task('summary-a')
  assert.equal(
    (await h.rpc('save', { id: before.id, revision: before.revision, selection: { mode: 'conversation' } })).ok,
    true
  )
  const stale = await h.rpc('instructions', { id: before.id, revision: before.revision, instructions: 'stale' })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'conflict')
  assert.notEqual((await h.task('summary-a')).revision, before.revision)
})

await test('모든 로케일 메타데이터는 같은 키와 비어 있지 않은 번역을 제공한다', async () => {
  const directory = new URL('../locale/', import.meta.url)
  const resources = await Promise.all(
    (await readdir(directory))
      .filter((file) => file.endsWith('.json'))
      .map(async (file) => JSON.parse(await readFile(new URL(file, directory), 'utf8')))
  )
  const keys = Object.keys(resources[0].meta).sort()
  fc.assert(
    fc.property(fc.constantFrom(...resources), (resource) => {
      assert.deepEqual(Object.keys(resource.meta).sort(), keys)
      for (const value of Object.values(resource.meta)) assert.ok(value.trim())
    }),
    { numRuns: 100 }
  )
})

await test('제목 생성기의 시작 실패는 모델 설정 API를 비활성화하지 않는다', async (t) => {
  const h = await fixture(t, { titleFailed: true })
  const view = await h.rpc('describe')
  assert.equal(view.ok, true)
  assert.ok(view.value.tasks.some((task) => task.owner.entryId === 'summary-a'))
})
