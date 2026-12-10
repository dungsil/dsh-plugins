import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import * as plugin from '../dist/index.js'

const definition = plugin.modelSettingsDefinition

const instructionsArb = fc.option(fc.string(), { nil: null })

const selectionArb = fc.oneof(
  fc.constant({ mode: 'auxiliary' }),
  fc.constant({ mode: 'conversation' }),
  fc.record({
    mode: fc.constant('model'),
    reasoningEffort: fc.option(fc.string({ minLength: 1 }), { nil: null }),
    route: fc.record({ model: fc.string({ minLength: 1 }), provider: fc.string({ minLength: 1 }) }),
  })
)

const settingsArb = fc.record({ instructions: instructionsArb, selection: selectionArb })

const configArb = fc.record({
  extra: fc.jsonValue(),
  model: fc.option(fc.string(), { nil: undefined }),
  modelSettings: fc.option(
    fc.record({
      inherit: fc.constantFrom('auxiliary', 'conversation'),
      instructions: fc.option(fc.string(), { nil: undefined }),
    }),
    { nil: undefined }
  ),
  provider: fc.option(fc.string(), { nil: undefined }),
  reasoningEffort: fc.option(fc.string(), { nil: undefined }),
})

await test('임의의 모델 설정은 저장하고 다시 읽어도 그대로다', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value))
  fc.assert(
    fc.property(configArb, settingsArb, (config, settings) => {
      assert.deepEqual(plain(definition.read(definition.write(config, settings))), plain(settings))
    }),
    { numRuns: 200 }
  )
})

await test('저장은 관리 대상이 아닌 설정 키를 값 그대로 보존한다', () => {
  fc.assert(
    fc.property(configArb, settingsArb, (config, settings) => {
      const saved = definition.write(config, settings)
      assert.deepEqual(saved.extra, config.extra)
      assert.equal(Object.hasOwn(saved, 'extra'), true)
    }),
    { numRuns: 150 }
  )
})

await test('임의의 설정 값에서도 read는 던지지 않는다', () => {
  fc.assert(
    fc.property(
      fc.record({
        model: fc.anything(),
        modelSettings: fc.anything(),
        provider: fc.anything(),
        reasoningEffort: fc.anything(),
      }),
      (config) => {
        definition.read(config)
      }
    ),
    { numRuns: 200 }
  )
})

await test('기본 지침은 항상 리소스 자리표시자를 포함한 비어 있지 않은 문자열이다', () => {
  fc.assert(
    fc.property(fc.anything(), (config) => {
      const text = definition.defaultInstructions(config)
      assert.equal(typeof text, 'string')
      assert.ok(text.trim().length > 0)
      assert.ok(text.includes('{{resources}}'))
    }),
    { numRuns: 50 }
  )
})
