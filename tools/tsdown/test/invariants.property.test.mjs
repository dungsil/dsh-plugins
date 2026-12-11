import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import fc from 'fast-check'
import { clientConfig, nodeConfig } from '../src/index.ts'

await test('clientConfig는 브라우저 모듈 로더 기본값을 제공한다', () => {
  const config = clientConfig('plugin-id', {})
  assert.equal(config.format, 'cjs')
  assert.equal(config.platform, 'browser')
  assert.equal(config.target, 'es2023')
  assert.equal(config.dts, false)
  assert.equal(config.inputOptions.platform, 'browser')
  assert.equal(config.loader['.svg'], 'text')
  assert.deepEqual(config.outExtensions(), { js: '.js' })
  assert.match(config.banner, /window\.__ModuleLoader__\.load/)
  assert.match(config.footer, /return module\.exports; \} \}\);/)
})

await test('clientConfig는 전달한 옵션으로 기본값을 덮어쓴다', () => {
  fc.assert(
    fc.property(
      fc.record(
        {
          format: fc.constantFrom('esm', 'cjs', 'iife'),
          target: fc.constantFrom('es2020', 'es2022', 'node24'),
          dts: fc.boolean(),
          minify: fc.boolean(),
        },
        { requiredKeys: ['format', 'target'] }
      ),
      (options) => {
        const config = clientConfig('plugin-id', options)
        for (const [key, value] of Object.entries(options)) assert.deepEqual(config[key], value)
        assert.equal(config.platform, 'browser')
      }
    )
  )
})

await test('clientConfig의 배너와 푸터는 임의의 이름을 가진 유효한 모듈 팩토리를 이룬다', () => {
  fc.assert(
    fc.property(fc.string(), fc.jsonValue(), (name, value) => {
      const { banner, footer } = clientConfig(name, {})
      if (typeof banner !== 'string' || typeof footer !== 'string') assert.fail('배너와 푸터는 문자열이다')
      const source = `${banner}\nexports.value = value\n${footer}`
      let loaded
      const window = {
        __ModuleLoader__: {
          load: ({ id, factory }) => {
            loaded = { id, exports: factory(() => ({})) }
          },
        },
      }
      runInNewContext(source, { window, value })
      assert.equal(loaded.id, name)
      assert.equal(loaded.exports.value, value)
    })
  )
})

await test('nodeConfig는 Node ESM 진입점 기본값을 제공한다', () => {
  assert.deepEqual(nodeConfig.entry, ['src/index.ts'])
  assert.equal(nodeConfig.format, 'esm')
  assert.equal(nodeConfig.platform, 'node')
  assert.equal(nodeConfig.target, 'node24')
  assert.equal(nodeConfig.fixedExtension, false)
  assert.equal(nodeConfig.dts, false)
  assert.equal(nodeConfig.banner, undefined)
  assert.equal(nodeConfig.footer, undefined)
})
