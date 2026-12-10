import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { createTaskQueue } from '../src/index.ts'

const tick = () => new Promise((resolve) => setImmediate(resolve))
const signalOf = () => new AbortController().signal

await test('한도는 양의 안전한 정수만 받고 그 밖의 수는 항상 RangeError이다', () => {
  fc.assert(
    fc.property(
      fc.double({ noDefaultInfinity: false, noNaN: false }),
      fc.integer({ min: 0, max: 3 }),
      (value, other) => {
        const validConcurrency = Number.isSafeInteger(value) && value >= 1
        if (validConcurrency)
          assert.equal(typeof createTaskQueue({ concurrency: value, maxPending: other }), 'function')
        else assert.throws(() => createTaskQueue({ concurrency: value, maxPending: other }), RangeError)
        const validPending = Number.isSafeInteger(value) && value >= 0
        if (validPending) assert.equal(typeof createTaskQueue({ concurrency: 1, maxPending: value }), 'function')
        else assert.throws(() => createTaskQueue({ concurrency: 1, maxPending: value }), RangeError)
      }
    )
  )
})

await test('모든 작업이 끝나면 동시 실행 슬롯을 다시 전부 사용할 수 있다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 0, max: 6 }), async (concurrency, initial) => {
      const run = createTaskQueue({ concurrency, maxPending: 0 })
      const signal = signalOf()
      const gates = Array.from({ length: initial }, () => Promise.withResolvers())
      const tasks = gates.map((gate) => run(signal, () => gate.promise))
      const settled = tasks.map((task) => task.catch(() => {}))
      for (const gate of gates) {
        gate.resolve()
        await tick()
      }
      await Promise.all(settled)
      const probes = Array.from({ length: concurrency }, () => run(signal, async () => 'ok'))
      assert.deepEqual(await Promise.all(probes), Array(concurrency).fill('ok'))
    }),
    { numRuns: 20 }
  )
})

await test('접수한 작업은 저마다의 결과나 오류로 정확히 한 번 정착한다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 3 }),
      fc.array(fc.oneof(fc.integer(), fc.string(), fc.constant(null), fc.constant(undefined)), {
        maxLength: 8,
      }),
      async (concurrency, values) => {
        const run = createTaskQueue({ concurrency, maxPending: values.length })
        const signal = signalOf()
        const tasks = values.map((value, index) =>
          run(signal, async () => {
            if (index % 3 === 2) throw new Error(`failure-${index}`)
            return value
          })
        )
        const outcomes = await Promise.allSettled(tasks)
        outcomes.forEach((outcome, index) => {
          if (index % 3 === 2) {
            assert.equal(outcome.status, 'rejected')
            assert.equal(outcome.reason.message, `failure-${index}`)
          } else {
            assert.deepEqual(outcome, { status: 'fulfilled', value: values[index] })
          }
        })
      }
    ),
    { numRuns: 30 }
  )
})

await test('이미 취소된 신호는 작업을 실행하지 않고 신호의 사유로 거부한다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.oneof(fc.string(), fc.integer(), fc.constant(undefined)), async (reason) => {
      const run = createTaskQueue({ concurrency: 1, maxPending: 0 })
      const controller = new AbortController()
      controller.abort(reason)
      let ran = false
      const task = run(controller.signal, async () => {
        ran = true
      })
      try {
        await task
        assert.fail('거부되어야 한다')
      } catch (error) {
        assert.equal(error, controller.signal.reason)
      }
      assert.equal(ran, false)
    }),
    { numRuns: 20 }
  )
})
