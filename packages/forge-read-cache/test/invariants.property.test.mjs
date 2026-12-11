import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { MAX_CACHE_ENTRIES, READY_TTL_MS, RepositoryReads, UNREADY_TTL_MS } from '../src/repository-reads.ts'

const HOST = 'forge.example'
const READY = { message: null, signIn: null, state: 'ready' }
const SIGNED_OUT = { message: 'sign in first', signIn: null, state: 'unauthenticated' }
const UNAVAILABLE = { message: 'tea is not installed', signIn: null, state: 'unavailable' }
const HEAD_REFS = [{ number: 42, repository: { forge: 'forgejo', host: HOST, name: 'project', owner: 'team' } }]

const repositoryOf = (overrides = {}) => ({
  forge: 'forgejo',
  host: HOST,
  name: 'project',
  owner: 'team',
  ...overrides,
})
const signal = () => new AbortController().signal

/** 시계를 직접 옮기는 테스트용 시간. */
const clockOf = () => {
  let now = 0
  return {
    advance: (ms) => {
      now += ms
    },
    now: () => now,
  }
}

/** 실행 횟수를 세는 로그인 확인. */
const probeOf = (value) => {
  let calls = 0
  return {
    calls: () => calls,
    run: async () => {
      calls += 1
      return value
    },
  }
}

await test('성공한 로그인 확인은 신뢰 시간 전까지만 재사용하고 경계와 그 이후에는 다시 읽는다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.nat({ max: READY_TTL_MS * 2 }), async (elapsed) => {
      const clock = clockOf()
      const reads = new RepositoryReads(signal(), { now: clock.now })
      const probe = probeOf(READY)
      await reads.readiness('forgejo', HOST, probe.run, signal())
      clock.advance(elapsed)
      await reads.readiness('forgejo', HOST, probe.run, signal())
      assert.equal(probe.calls(), elapsed < READY_TTL_MS ? 1 : 2)
    }),
    { numRuns: 100 }
  )
})

await test('로그인이 필요하거나 도구가 없다는 답은 더 짧은 신뢰 시간 뒤에 다시 읽는다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(SIGNED_OUT, UNAVAILABLE),
      fc.nat({ max: UNREADY_TTL_MS * 2 }),
      async (answer, elapsed) => {
        const clock = clockOf()
        const reads = new RepositoryReads(signal(), { now: clock.now })
        const probe = probeOf(answer)
        await reads.readiness('forgejo', HOST, probe.run, signal())
        clock.advance(elapsed)
        await reads.readiness('forgejo', HOST, probe.run, signal())
        assert.equal(probe.calls(), elapsed < UNREADY_TTL_MS ? 1 : 2)
      }
    ),
    { numRuns: 100 }
  )
})

await test('캐시 상한을 넘는 동안에도 가장 최근에 쓴 항목만 남겨 실행을 한 번으로 유지한다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.nat({ max: MAX_CACHE_ENTRIES + 8 }), { maxLength: MAX_CACHE_ENTRIES + 20 }),
      async (accesses) => {
        const reads = new RepositoryReads(signal(), { now: () => 0 })
        const calls = new Map()
        const expected = new Map()
        let leastRecent = []
        for (const index of accesses) {
          await reads.findByHead(
            'forgejo',
            repositoryOf(),
            `feat/${String(index)}`,
            async () => {
              calls.set(index, (calls.get(index) ?? 0) + 1)
              return HEAD_REFS
            },
            signal()
          )
          if (!leastRecent.includes(index)) expected.set(index, (expected.get(index) ?? 0) + 1)
          leastRecent = leastRecent.filter((key) => key !== index)
          leastRecent.push(index)
          if (leastRecent.length > MAX_CACHE_ENTRIES) leastRecent.shift()
        }
        assert.deepEqual(
          [...calls].sort(([a], [b]) => a - b),
          [...expected].sort(([a], [b]) => a - b)
        )
      }
    ),
    { numRuns: 15 }
  )
})

await test('호스트 이름은 대소문자를 구분하지 않고 계열과 브랜치는 구분해 공유한다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.domain(), fc.string(), fc.string(), fc.string(), async (host, owner, name, branch) => {
      const reads = new RepositoryReads(signal())
      const probe = probeOf(READY)
      await reads.readiness('forgejo', host, probe.run, signal())
      await reads.readiness('forgejo', host.toUpperCase(), probe.run, signal())
      assert.equal(probe.calls(), 1)
      await reads.readiness('gitea', host, probe.run, signal())
      assert.equal(probe.calls(), 2)

      const lookup = probeOf(HEAD_REFS)
      await reads.findByHead('forgejo', repositoryOf({ host, owner, name }), branch, lookup.run, signal())
      await reads.findByHead(
        'forgejo',
        repositoryOf({ host: host.toUpperCase(), owner: owner.toUpperCase(), name: name.toUpperCase() }),
        branch,
        lookup.run,
        signal()
      )
      assert.equal(lookup.calls(), 1)
      const upperBranch = branch.toUpperCase()
      await reads.findByHead('forgejo', repositoryOf({ host, owner, name }), upperBranch, lookup.run, signal())
      assert.equal(lookup.calls(), branch === upperBranch ? 1 : 2)
      await reads.findByHead('gitea', repositoryOf({ host, owner, name }), branch, lookup.run, signal())
      assert.equal(lookup.calls(), (branch === upperBranch ? 1 : 2) + 1)
    }),
    { numRuns: 50 }
  )
})

await test('동시에 온 호출은 한 번만 실행하고 일부가 취소돼도 남은 호출자에게 결과를 준다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), async (leaving) => {
      const reads = new RepositoryReads(signal())
      const gate = Promise.withResolvers()
      let calls = 0
      const run = async () => {
        calls += 1
        return await gate.promise
      }
      const reason = new Error('no longer needed')
      const callers = leaving.map(() => {
        const abort = new AbortController()
        const promise = reads.readiness('forgejo', HOST, run, abort.signal)
        return { abort, promise }
      })
      callers.forEach((caller, index) => {
        if (leaving[index]) caller.abort.abort(reason)
      })
      gate.resolve(READY)
      const outcomes = await Promise.allSettled(callers.map((caller) => caller.promise))
      outcomes.forEach((outcome, index) => {
        if (leaving[index]) {
          assert.equal(outcome.status, 'rejected')
          assert.equal(outcome.reason, reason)
        } else {
          assert.deepEqual(outcome.value, READY)
        }
      })
      assert.equal(calls, 1)
    }),
    { numRuns: 50 }
  )
})

await test('실패한 읽기는 기억하지 않으므로 다음 호출이 다시 실행한다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), async (message) => {
      const reads = new RepositoryReads(signal())
      let calls = 0
      const run = () => {
        calls += 1
        return calls === 1 ? Promise.reject(new Error(message)) : Promise.resolve(READY)
      }
      await assert.rejects(reads.readiness('forgejo', HOST, run, signal()), (error) => error.message === message)
      assert.deepEqual(await reads.readiness('forgejo', HOST, run, signal()), READY)
      assert.equal(calls, 2)
    }),
    { numRuns: 50 }
  )
})

await test('forgetHost는 그 호스트의 로그인 확인만 버린다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.domain(), fc.domain(), async (first, second) => {
      const reads = new RepositoryReads(signal())
      const probe = probeOf(READY)
      await reads.readiness('forgejo', first, probe.run, signal())
      await reads.readiness('forgejo', second, probe.run, signal())
      reads.forgetHost(first)
      await reads.readiness('forgejo', first, probe.run, signal())
      await reads.readiness('forgejo', second, probe.run, signal())
      assert.equal(probe.calls(), first.toLowerCase() === second.toLowerCase() ? 4 : 3)
    }),
    { numRuns: 50 }
  )
})
