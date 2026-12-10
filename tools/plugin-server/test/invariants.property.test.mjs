import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { gitProcessEnvironment } from '../src/git-env.ts'
import { parseRpcRequest, rpcResponse } from '../src/rpc.ts'

const envelope = (method, rpcId, payload) =>
  new Request('https://host/api/x', {
    method: 'POST',
    body: JSON.stringify({ type: 'client-request', rpcId, method, payload }),
    headers: { 'content-type': 'application/json' },
  })
const post = (body) =>
  new Request('https://host/api/x', { method: 'POST', body, headers: { 'content-type': 'application/json' } })

await test('유효한 봉투는 rpcId와 payload를 그대로 돌려준다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string(),
      fc.string(),
      fc.jsonValue().map((value) => JSON.parse(JSON.stringify(value))),
      async (rpcId, method, payload) => {
        assert.deepEqual(await parseRpcRequest(envelope(method, rpcId, payload), method), { rpcId, payload })
      }
    )
  )
})

await test('메서드가 다르면 같은 봉투도 받지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.string(), fc.jsonValue(), async (rpcId, method, payload) => {
      assert.equal(await parseRpcRequest(envelope(method, rpcId, payload), `${method}x`), null)
    })
  )
})

await test('임의의 본문과 메서드에서 예외를 던지지 않고 봉투 형태만 통과시킨다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), fc.string(), async (body, method) => {
      const parsed = await parseRpcRequest(post(body), method)
      assert.ok(parsed === null || (typeof parsed.rpcId === 'string' && 'payload' in parsed))
    })
  )
})

await test('임의의 JSON 본문은 일치하는 client-request 봉투일 때만 통과한다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.jsonValue(), fc.string(), async (body, method) => {
      const parsed = await parseRpcRequest(post(JSON.stringify(body)), method)
      const isEnvelope =
        typeof body === 'object' &&
        body !== null &&
        !Array.isArray(body) &&
        body.type === 'client-request' &&
        typeof body.rpcId === 'string' &&
        body.method === method
      assert.equal(parsed !== null, isEnvelope)
    })
  )
})

await test('응답 봉투는 JSON으로 표현 가능한 임의의 결과를 server-response로 감싸고 캐시를 금지한다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string(),
      fc.jsonValue().map((value) => JSON.parse(JSON.stringify(value))),
      async (rpcId, result) => {
        const response = rpcResponse(rpcId, result)
        assert.equal(response.status, 200)
        assert.equal(response.headers.get('cache-control'), 'no-store')
        assert.deepEqual(await response.json(), { type: 'server-response', rpcId, result })
      }
    )
  )
})

await test('git 환경은 저장소 재지정 키를 항상 비우고 추가 항목이 마지막에 이긴다', () => {
  const base = gitProcessEnvironment()
  const repositoryKeys = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_CONFIG',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CEILING_DIRECTORIES',
    'GIT_PREFIX',
    'GIT_SHALLOW_FILE',
    'GIT_GRAFT_FILE',
    'GIT_REPLACE_REF_BASE',
    'GIT_ATTR_SOURCE',
  ]
  for (const key of repositoryKeys) assert.equal(base[key], undefined)
  fc.assert(
    fc.property(
      fc.dictionary(fc.stringMatching(/^[A-Z_][A-Z0-9_]{0,10}$/), fc.option(fc.string(), { nil: undefined })),
      (extra) => {
        const snapshot = Object.entries(extra)
        const env = gitProcessEnvironment(extra)
        assert.deepEqual(env, { ...base, ...extra })
        assert.deepEqual(gitProcessEnvironment(extra), env)
        assert.deepEqual(Object.entries(extra), snapshot)
        for (const key of repositoryKeys) if (!Object.hasOwn(extra, key)) assert.equal(env[key], undefined)
      }
    )
  )
})
