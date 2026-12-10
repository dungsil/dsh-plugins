import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { createTaskQueue } from '../src/index.ts'

// 852855f fix(process): Git 조회 동시 실행과 DSH 보조 프로세스 폭증을 제한한다 (#161)
function deferred() {
  return Promise.withResolvers()
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
const signalOf = () => new AbortController().signal

await test('임의의 한도에서 실행 중인 작업 수가 동시 실행 수를 넘지 않고 대기 한도까지만 접수한다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 3 }),
      fc.integer({ min: 0, max: 3 }),
      fc.integer({ min: 0, max: 10 }),
      async (concurrency, maxPending, total) => {
        const run = createTaskQueue({ concurrency, maxPending })
        const signal = signalOf()
        const gates = Array.from({ length: total }, deferred)
        let active = 0
        let peak = 0
        const started = []
        const tasks = gates.map((gate, index) =>
          run(signal, async () => {
            started.push(index)
            active++
            peak = Math.max(peak, active)
            await gate.promise
            active--
            return index
          })
        )
        const outcomes = tasks.map((task) =>
          task.then(
            (value) => ({ value }),
            (error) => ({ error })
          )
        )
        const accepted = Math.min(total, concurrency + maxPending)
        assert.deepEqual(
          started,
          Array.from({ length: Math.min(total, concurrency) }, (_, index) => index)
        )
        for (const gate of gates) {
          gate.resolve()
          await tick()
        }
        const settled = await Promise.all(outcomes)
        assert.ok(peak <= concurrency)
        assert.deepEqual(
          started,
          Array.from({ length: accepted }, (_, index) => index)
        )
        settled.forEach((outcome, index) => {
          if (index < accepted) assert.deepEqual(outcome, { value: index })
          else assert.equal(outcome.error.message, 'busy')
        })
      }
    ),
    { numRuns: 20 }
  )
})

await test('실행 중인 작업을 취소해도 정리 작업이 끝날 때까지 다음 작업을 시작하지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (concurrency) => {
      const run = createTaskQueue({ concurrency, maxPending: 1 })
      const gates = Array.from({ length: concurrency }, deferred)
      const controllers = gates.map(() => new AbortController())
      const running = gates.map((gate, index) =>
        run(controllers[index].signal, async () => {
          await gate.promise
          controllers[index].signal.throwIfAborted()
        })
      )
      running.forEach((task) => task.catch(() => {}))
      controllers[0].abort()
      let entered = false
      const replacement = run(signalOf(), async () => {
        entered = true
      })
      await tick()
      assert.equal(entered, false)
      gates[0].resolve()
      await assert.rejects(running[0], { name: 'AbortError' })
      await replacement
      assert.equal(entered, true)
      for (const gate of gates.slice(1)) gate.resolve()
      await Promise.allSettled(running)
    }),
    { numRuns: 10 }
  )
})

await test('대기 중 취소한 작업은 실행하지 않고 그 자리를 다음 작업에 내준다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 3 }), async (concurrency) => {
      const run = createTaskQueue({ concurrency, maxPending: 2 })
      const gate = deferred()
      const blockers = Array.from({ length: concurrency }, () => run(signalOf(), () => gate.promise))
      blockers.forEach((task) => task.catch(() => {}))
      const controller = new AbortController()
      let entered = false
      const cancelled = run(controller.signal, async () => {
        entered = true
      })
      const rejected = assert.rejects(cancelled, { name: 'AbortError' })
      controller.abort()
      await rejected
      const next = run(signalOf(), async () => 'next')
      gate.resolve()
      await Promise.all(blockers)
      assert.equal(await next, 'next')
      assert.equal(entered, false)
    }),
    { numRuns: 10 }
  )
})
