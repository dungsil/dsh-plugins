import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import fc from 'fast-check'

// src 모듈은 tsc 관례대로 .js 확장자로 서로를 가리키므로 테스트에서만 .ts로 해석한다.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && specifier.endsWith('.js') && context.parentURL?.endsWith('.ts'))
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context)
      throw error
    }
  },
})

const { apiKeyQuotaProvider, isDisabled, mergeAPIKeyAccounts } = await import('../src/api-key-accounts.ts')
const { fetchQuota, supportsQuota } = await import('../src/quota.ts')
const { providerFamilies } = await import('../src/protocol.ts')

const quotaCodes = ['invalid', 'invalid_response', 'upstream_failed', 'unsupported']

await test('비활성 판정은 임의의 값에 대해 예외 없이 불리언을 돌려주고 멱등이다', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      const first = isDisabled(value)
      assert.equal(typeof first, 'boolean')
      assert.equal(isDisabled(first), first)
    }),
    { numRuns: 300 }
  )
})

await test('비활성 표기 집합은 참 값을 모두 비활성으로, 거짓 표기는 모두 활성으로 판정한다', () => {
  for (const value of [true, 1, -1, 0.5, NaN, '1', 'true', ' TRUE ', 'yes']) {
    if (value === 'yes') assert.equal(isDisabled(value), false)
    else assert.equal(isDisabled(value), true)
  }
  for (const value of [false, 0, '', '0', 'false', ' False ', null, undefined, {}, []])
    assert.equal(isDisabled(value), false)
})

await test('API 키 쿼터 공급자 판별은 임의의 문자열에도 예외 없이 정규 HTTPS URL에만 값을 돌려준다', () => {
  fc.assert(
    fc.property(fc.string(), fc.nat({ max: 5 }), (value, slashes) => {
      const provider = apiKeyQuotaProvider(value)
      assert.ok(provider === undefined || provider === 'opencode-go' || provider === 'ollama-cloud')
      if (provider === undefined) return
      const url = new URL(value.trim())
      assert.equal(url.protocol, 'https:')
      assert.equal(url.username, '')
      assert.equal(url.password, '')
      assert.equal(url.port, '')
      assert.equal(url.search, '')
      assert.equal(url.hash, '')
      assert.equal(provider, url.hostname === 'opencode.ai' ? 'opencode-go' : 'ollama-cloud')
      assert.equal(url.hostname === 'opencode.ai' || url.hostname === 'ollama.com', true)
      // 경로 끝의 슬래시는 정규화되어 같은 판정을 낸다.
      assert.equal(apiKeyQuotaProvider(`${value.trim()}${'/'.repeat(slashes)}`), provider)
    }),
    { numRuns: 300 }
  )
})

await test('쿼터 지원 판정은 임의의 계정 객체에 대해 예외 없이 불리언을 돌려주고 비활성 계정은 절대 지원하지 않는다', () => {
  fc.assert(
    fc.property(
      fc.dictionary(fc.string(), fc.jsonValue()),
      fc.oneof(fc.constant(true), fc.jsonValue()),
      (account, disabled) => {
        assert.equal(typeof supportsQuota(account), 'boolean')
        assert.equal(supportsQuota({ ...account, disabled: true }), false)
        if (isDisabled(disabled)) assert.equal(supportsQuota({ ...account, disabled }), false)
      }
    ),
    { numRuns: 300 }
  )
})

const quotaAccount = fc.record({
  provider: fc.constantFrom(
    'codex',
    'claude',
    'kimi',
    'opencode-go',
    'ollama-cloud',
    'antigravity',
    'devin',
    'xai',
    'meta'
  ),
  auth_index: fc.string({ minLength: 1 }),
})

await test('임의의 업스트림 응답에서 쿼터 조회는 알려진 오류를 던지거나 경계를 지키는 관측값만 만든다', async () => {
  await fc.assert(
    fc.asyncProperty(
      quotaAccount,
      fc.jsonValue(),
      fc.constantFrom(200, 200, 200, 500),
      async (account, payload, statusCode) => {
        const outcome = await fetchQuota(account, async (path) => {
          if (path === 'requests/api-call') return { status_code: statusCode, body: JSON.stringify(payload) }
          return payload
        }).then(
          (value) => ({ value }),
          (error) => ({ error })
        )
        if (outcome.error !== undefined) {
          assert.ok(outcome.error instanceof Error)
          assert.equal(quotaCodes.includes(outcome.error.message), true, outcome.error.message)
          return
        }
        const value = outcome.value
        assert.equal(new Date(value.observedAt).toISOString(), value.observedAt)
        assert.ok(Array.isArray(value.windows))
        assert.ok(value.windows.length <= 100)
        for (const window of value.windows) {
          assert.equal(typeof window.id, 'string')
          assert.ok(window.id.length > 0)
          if (window.usedPercent !== undefined) assert.ok(window.usedPercent >= 0 && window.usedPercent <= 100)
          if (window.periodSeconds !== undefined) assert.ok(window.periodSeconds > 0)
          if (window.resetAt !== undefined) assert.equal(new Date(window.resetAt).toISOString(), window.resetAt)
        }
        if (value.plan !== undefined) {
          assert.equal(typeof value.plan, 'string')
          assert.ok(value.plan.length > 0 && value.plan.length <= 64)
        }
      }
    ),
    { numRuns: 100 }
  )
})

const familyConfig = fc.dictionary(
  fc.constantFrom(...providerFamilies),
  fc.oneof(
    fc.constant(null),
    fc.array(
      fc.record({
        name: fc.string(),
        'base-url': fc.option(
          fc.constantFrom('https://opencode.ai/zen/go', 'https://ollama.com', 'https://example.com'),
          {
            nil: undefined,
          }
        ),
        disabled: fc.option(fc.jsonValue(), { nil: undefined }),
        keys: fc.array(
          fc.record({
            'base-url': fc.option(fc.constantFrom('https://opencode.ai/zen/go/v1/chat', 'https://ollama.com/api'), {
              nil: undefined,
            }),
            auth_index: fc.option(fc.string(), { nil: undefined }),
            disabled: fc.option(fc.jsonValue(), { nil: undefined }),
          }),
          { maxLength: 3 }
        ),
      }),
      { maxLength: 2 }
    ),
    fc.jsonValue()
  )
)

const accountRow = fc.record({
  name: fc.string(),
  auth_index: fc.option(fc.string(), { nil: undefined }),
  modtime: fc.option(fc.string(), { nil: undefined }),
  updated_at: fc.option(fc.string(), { nil: undefined }),
  disabled: fc.option(fc.boolean(), { nil: undefined }),
})

await test('API 키 계정 병합은 기존 행을 보존하고 같은 설정을 다시 적용해도 결과가 늘어나거나 바뀌지 않는다', () => {
  fc.assert(
    fc.property(
      fc.array(accountRow, { maxLength: 5 }),
      familyConfig,
      fc.string(),
      (accounts, families, configRevision) => {
        const config = { 'api-keys': families }
        const outcome = (() => {
          try {
            return { value: mergeAPIKeyAccounts(accounts, config, configRevision) }
          } catch (error) {
            return { error }
          }
        })()
        if (outcome.error !== undefined) {
          assert.equal(outcome.error.message, 'invalid_response')
          return
        }
        const merged = outcome.value
        assert.ok(Array.isArray(merged))
        assert.ok(merged.length >= accounts.length)
        assert.deepEqual(merged.slice(0, accounts.length), accounts)
        merged.forEach((row, index) => {
          if (index < accounts.length) return
          assert.equal(row.source, 'config')
          assert.equal(row.runtime_only, true)
          assert.equal(row.quotaConfigRevision, configRevision)
          assert.ok(['opencode-go', 'ollama-cloud'].includes(row.provider))
          assert.equal(typeof row.auth_index, 'string')
          assert.match(row.name, /^(.*) · [1-9]\d*$/u)
          assert.equal(typeof row.disabled, 'boolean')
        })
        // 빈 auth_index는 기존 행과 대응되지 않으므로 재병합 시 중복될 수 있다.
        if (merged.every((row) => row.auth_index))
          assert.deepEqual(mergeAPIKeyAccounts(merged, config, configRevision), merged)
      }
    ),
    { numRuns: 200 }
  )
})

await test('API 키 설정이 없으면 계정 목록을 그대로 복사해 돌려준다', () => {
  fc.assert(
    fc.property(fc.array(accountRow, { maxLength: 5 }), fc.string(), fc.string(), (accounts, revision, key) => {
      const result = mergeAPIKeyAccounts(accounts, { [key]: {} }, revision)
      assert.deepEqual(result, accounts)
      assert.notStrictEqual(result, accounts)
    }),
    { numRuns: 100 }
  )
})
