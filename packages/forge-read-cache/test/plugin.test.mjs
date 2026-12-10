import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import ForgeService from '@deepseek-ai/dsh-experimental-forge'

import * as plugin from '../dist/index.js'

const { inject, name } = plugin
const ORIGINAL = Symbol.for('cordis.original')
const READY = { message: null, signIn: null, state: 'ready' }
const SIGNED_OUT = { message: 'sign in first', signIn: null, state: 'unauthenticated' }
const repositoryOf = (overrides = {}) => ({
  forge: 'github',
  host: 'github.com',
  name: 'repo',
  owner: 'owner',
  ...overrides,
})
const refs = [{ number: 7, repository: repositoryOf() }]
const signal = () => new AbortController().signal

/** 호출 횟수를 세는 forge 공급자. */
const providerOf = ({ forge = 'github', host = 'github.com', readiness = READY } = {}) => {
  const calls = { readiness: 0, find: 0 }
  const provider = {
    forge,
    hosts: [host],
    label: forge,
    changeRequestNoun: 'pull request',
    repositoryFromRemote: () => undefined,
    changeRequestFromUrl: () => undefined,
    changeRequestUrl: () => `https://${host}/`,
    readiness: async (_host, _signal) => {
      calls.readiness += 1
      await Promise.resolve()
      return readiness
    },
    findByHead: async (_repository, _branch, _signal) => {
      calls.find += 1
      await Promise.resolve()
      return refs
    },
  }
  return { calls, provider }
}

/** 실제 cordis `Context`에 공식 forge 서비스를 올린 시험대. */
const contextOf = async (t) => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(ForgeService, {
    activeIntervalMs: 30000,
    idleIntervalMs: 120000,
    maxBackoffMs: 600000,
    fetchTimeoutMs: 30000,
  })
  return ctx
}

/** `ctx.forge`를 주입받는 다른 소비자 플러그인을 올리고 그 컨텍스트를 돌려준다. */
const consumerOf = async (ctx, setup = () => {}) => {
  let consumer
  await ctx.plugin({
    name: 'forge-consumer',
    inject: ['forge'],
    apply: (inner) => {
      consumer = inner
      setup(inner)
    },
  })
  return consumer
}

await describe('플러그인은 저장소 단위로 forge 읽기를 공유한다', async () => {
  await it('forge 서비스만 주입하고 플러그인 이름을 유지한다', () => {
    assert.equal(name, 'dungsil-forge-read-cache')
    assert.deepEqual([...inject], ['forge'])
  })

  await it('다른 소비자의 ctx.forge 로그인 확인을 한 번만 실행한다', async (t) => {
    const ctx = await contextOf(t)
    const { calls, provider } = providerOf()
    ctx.forge.register(provider)
    await ctx.plugin(plugin)
    const first = await consumerOf(ctx)
    const second = await consumerOf(ctx)
    assert.deepEqual(await first.forge.readiness(repositoryOf(), signal()), READY)
    assert.deepEqual(await second.forge.readiness(repositoryOf({ host: 'GITHUB.COM' }), signal()), READY)
    assert.equal(calls.readiness, 1)
  })

  await it('저장소와 브랜치가 같을 때만 다른 소비자의 브랜치 조회를 공유한다', async (t) => {
    const ctx = await contextOf(t)
    const { calls, provider } = providerOf()
    ctx.forge.register(provider)
    await ctx.plugin(plugin)
    const first = await consumerOf(ctx)
    const second = await consumerOf(ctx)
    assert.deepEqual(await first.forge.findByHead(repositoryOf(), 'feat/one', signal()), refs)
    assert.deepEqual(await second.forge.findByHead(repositoryOf(), 'feat/one', signal()), refs)
    assert.equal(calls.find, 1)
    await second.forge.findByHead(repositoryOf(), 'feat/two', signal())
    assert.equal(calls.find, 2)
  })

  await it('먼저 등록된 소비자가 공급자 변경 이벤트에서 다시 읽어도 옛 캐시나 취소 오류를 받지 않는다', async (t) => {
    const ctx = await contextOf(t)
    const seen = []
    const consumer = await consumerOf(ctx, (inner) => {
      inner.on('forge/providers-changed', (family) => {
        const read = inner.forge.readiness(repositoryOf(), signal())
        seen.push(
          read.then(
            (value) => ({ family, value }),
            (error) => ({ family, error: String(error) })
          )
        )
      })
    })
    await ctx.plugin(plugin)

    const before = providerOf({ readiness: SIGNED_OUT })
    const unregister = ctx.forge.register(before.provider)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(await consumer.forge.readiness(repositoryOf(), signal()), SIGNED_OUT)
    assert.equal(before.calls.readiness, 1)

    await unregister()
    const after = providerOf({ readiness: READY })
    ctx.forge.register(after.provider)
    await new Promise((resolve) => setImmediate(resolve))

    const outcomes = await Promise.all(seen)
    assert.equal(outcomes.length, 3)
    assert.deepEqual(outcomes[0], { family: 'github', value: SIGNED_OUT })
    // 공급자가 빠진 직후에는 캐시한 옛 답이 아니라 공급자가 없다는 답을 받는다.
    assert.match(outcomes[1].error, /no provider is registered for "github"/)
    // 새 공급자로 시작한 읽기가 캐시 정리에 취소되지 않는다.
    assert.deepEqual(outcomes[2], { family: 'github', value: READY })
    assert.equal(after.calls.readiness, 1)
  })

  await it('다른 계열의 공급자가 바뀌어도 진행 중인 읽기와 캐시를 유지한다', async (t) => {
    const ctx = await contextOf(t)
    const github = providerOf()
    ctx.forge.register(github.provider)
    await ctx.plugin(plugin)
    const consumer = await consumerOf(ctx)
    const pending = consumer.forge.findByHead(repositoryOf(), 'main', signal())
    ctx.forge.register(providerOf({ forge: 'gitea', host: 'gitea.example' }).provider)
    assert.deepEqual(await pending, refs)
    await new Promise((resolve) => setImmediate(resolve))
    await consumer.forge.findByHead(repositoryOf(), 'main', signal())
    assert.equal(github.calls.find, 1)
  })

  await it('해제와 재적용 뒤에 공유 인스턴스에 own 프로퍼티를 남기지 않고 프로토타입 메서드로 복원한다', async (t) => {
    const ctx = await contextOf(t)
    const { calls, provider } = providerOf()
    ctx.forge.register(provider)
    const raw = ctx.forge[ORIGINAL]
    assert.ok(raw instanceof ForgeService)

    for (let round = 0; round < 2; round += 1) {
      const fork = ctx.plugin(plugin)
      await fork
      assert.ok(Object.hasOwn(raw, 'readiness'))
      assert.ok(Object.hasOwn(raw, 'findByHead'))
      await fork.dispose()
      assert.equal(Object.hasOwn(raw, 'readiness'), false)
      assert.equal(Object.hasOwn(raw, 'findByHead'), false)
      assert.equal(Reflect.get(raw, 'readiness'), Reflect.get(ForgeService.prototype, 'readiness'))
      assert.equal(Reflect.get(raw, 'findByHead'), Reflect.get(ForgeService.prototype, 'findByHead'))
    }

    // 해제 뒤에는 캐시 없이 공급자를 매번 부른다.
    const consumer = await consumerOf(ctx)
    await consumer.forge.readiness(repositoryOf(), signal())
    await consumer.forge.readiness(repositoryOf(), signal())
    assert.equal(calls.readiness, 2)
  })

  await it('해제할 때 그 위에 설치된 다른 래퍼를 덮어쓰지 않는다', async (t) => {
    const ctx = await contextOf(t)
    ctx.forge.register(providerOf().provider)
    const raw = ctx.forge[ORIGINAL]
    const fork = ctx.plugin(plugin)
    await fork
    const other = async () => READY
    raw.readiness = other
    await fork.dispose()
    assert.equal(raw.readiness, other)
    assert.equal(Object.hasOwn(raw, 'findByHead'), false)
  })
})
