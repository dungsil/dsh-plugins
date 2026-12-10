import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import fc from 'fast-check'

import * as plugin from '../dist/index.js'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const family = manifest.name.endsWith('forgejo') ? 'forgejo' : 'gitea'
const Provider = plugin.ForgejoProvider ?? plugin.GiteaProvider
const host = family === 'forgejo' ? 'codeberg.org' : 'gitea.com'
const ref = { repository: { forge: family, host, owner: 'owner', name: 'repo' }, number: 7 }
const signal = () => new AbortController().signal
const sha = 'a'.repeat(40)

const SEGMENT_CHARS = 'abzAZ09_.-'
const segmentArb = fc
  .array(fc.constantFrom(...SEGMENT_CHARS.split('')), { minLength: 1, maxLength: 12 })
  .map((characters) => characters.join(''))
  .filter((value) => value !== '.' && value !== '..')
const numberArb = fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER })

const fixtureOf = (headSha, overrides = {}) => ({
  number: 7,
  html_url: `https://${host}/owner/repo/pulls/7`,
  title: 'Change',
  state: 'open',
  merged: false,
  draft: false,
  user: { login: 'author' },
  head: { ref: 'feature', sha: headSha, repo: { full_name: 'owner/repo' } },
  base: { ref: 'main', repo: { full_name: 'owner/repo' } },
  mergeable: true,
  additions: 3,
  deletions: 1,
  updated_at: '2026-11-01T00:00:00Z',
  closed_at: null,
  ...overrides,
})

function providerOf({ row = () => fixtureOf(sha), mergeReply } = {}) {
  const calls = []
  const run = async (args, abort) => {
    abort.throwIfAborted()
    calls.push(args)
    if (args[0] === 'login')
      return { exitCode: 0, stdout: JSON.stringify([{ name: 'account', url: `https://${host}` }]), stderr: '' }
    const endpoint = args.at(-1).split('/api/v1/')[1]
    if (endpoint.endsWith('/merge')) {
      const reply = mergeReply ?? { stdout: '', stderr: 'HTTP/2 200 OK\n', exitCode: 0 }
      return { exitCode: 0, ...reply }
    }
    if (endpoint.includes('/statuses/')) return { exitCode: 0, stdout: '[]', stderr: 'HTTP/2 200 OK\n' }
    return { exitCode: 0, stdout: JSON.stringify(row(endpoint)), stderr: 'HTTP/2 200 OK\n' }
  }
  return { calls, provider: new Provider(run, [host], 65536) }
}

const segment = (value) => /^[A-Za-z0-9_.-]+$/.test(value) && value !== '.' && value !== '..'

await test('repositoryFromRemote는 어떤 문자열에도 던지지 않고 설정한 호스트의 안전한 저장소만 돌려준다', () => {
  const { provider } = providerOf()
  fc.assert(
    fc.property(fc.string(), (raw) => {
      let repository
      assert.doesNotThrow(() => {
        repository = provider.repositoryFromRemote(raw)
      })
      if (repository === undefined) return
      assert.equal(repository.forge, family)
      assert.equal(repository.host, host)
      assert.ok(segment(repository.owner))
      assert.ok(segment(repository.name))
    }),
    { numRuns: 200 }
  )
})

await test('HTTPS와 SSH 원격 표기는 같은 저장소로 읽고 .git 접미사는 정규화한다', () => {
  const { provider } = providerOf()
  fc.assert(
    fc.property(segmentArb, segmentArb, (owner, name) => {
      fc.pre(!name.endsWith('.git'))
      const expected = { forge: family, host, owner, name }
      assert.deepEqual(provider.repositoryFromRemote(`https://${host}/${owner}/${name}.git`), expected)
      assert.deepEqual(provider.repositoryFromRemote(`https://${host}/${owner}/${name}`), expected)
      assert.deepEqual(provider.repositoryFromRemote(`git@${host}:${owner}/${name}.git`), expected)
    }),
    { numRuns: 100 }
  )
})

await test('changeRequestUrl과 changeRequestFromUrl은 안전한 번호와 이름에서 왕복한다', () => {
  const { provider } = providerOf()
  fc.assert(
    fc.property(segmentArb, segmentArb, numberArb, (owner, name, number) => {
      const value = { repository: { forge: family, host, owner, name }, number }
      assert.deepEqual(provider.changeRequestFromUrl(provider.changeRequestUrl(value)), value)
    }),
    { numRuns: 100 }
  )
})

await test('changeRequestFromUrl은 임의 문자열에도 던지지 않고 쿼리·해시·자격증명·0번은 거부한다', () => {
  const { provider } = providerOf()
  fc.assert(
    fc.property(fc.string(), (raw) => {
      assert.doesNotThrow(() => provider.changeRequestFromUrl(raw))
    }),
    { numRuns: 200 }
  )
  fc.assert(
    fc.property(
      segmentArb,
      segmentArb,
      numberArb,
      fc.constantFrom('?x=1', '#frag', '/'),
      (owner, name, number, suffix) => {
        const base = `https://${host}/${owner}/${name}/pulls/${number}`
        assert.equal(provider.changeRequestFromUrl(base + suffix) === undefined, suffix !== '/')
        assert.equal(
          provider.changeRequestFromUrl(`https://user:secret@${host}/${owner}/${name}/pulls/${number}`),
          undefined
        )
        assert.equal(provider.changeRequestFromUrl(`https://${host}/${owner}/${name}/pulls/0`), undefined)
        assert.equal(provider.changeRequestFromUrl(`https://${host}/${owner}/${name}/pulls/0${number}`), undefined)
      }
    ),
    { numRuns: 100 }
  )
})

const readyRowArb = fc.record({
  state: fc.constantFrom('open', 'closed'),
  merged: fc.boolean(),
  draft: fc.boolean(),
  title: fc.oneof(fc.string(), fc.constant('WIP: change'), fc.constant('[WIP] change'), fc.constant('Draft: change')),
  mergeable: fc.constantFrom(true, false, undefined),
})

await test('merge는 준비된 같은 head에만 한 번 쓰고 닫힌 PR이나 다른 head에는 쓰지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(
      readyRowArb,
      fc.constantFrom('same', 'different', 'invalid'),
      fc.constantFrom('merge', 'squash', 'rebase'),
      async (row, head, method) => {
        const other = 'b'.repeat(40)
        const requested = head === 'same' ? sha : head === 'different' ? other : 'not-a-sha'
        const fixture = fixtureOf(sha, row)
        const { calls, provider } = providerOf({ row: () => fixture })
        const result = await provider.merge(ref, { method, headSha: requested }, signal())
        const draft = row.draft || /^\s*(?:\[WIP\]|WIP:|Draft:)/i.test(row.title)
        const ready = row.state === 'open' && !row.merged && !draft && row.mergeable !== false
        const writes = calls.filter((args) => args.includes('POST'))
        if (head === 'invalid') {
          assert.equal(result.code, 'failed')
          assert.equal(writes.length, 0)
        } else if (head === 'different') {
          assert.equal(result.code, 'stale')
          assert.equal(writes.length, 0)
        } else if (!ready) {
          assert.equal(result.code, 'failed')
          assert.equal(writes.length, 0)
        } else {
          assert.equal(result, undefined)
          assert.equal(writes.length, 1)
          const write = writes[0]
          assert.ok(write.includes(`head_commit_id=${sha}`))
          assert.ok(write.includes(`Do=${method}`))
          assert.ok(write.includes('delete_branch_after_merge=false'))
          assert.ok(write.includes('merge_when_checks_succeed=false'))
        }
      }
    ),
    { numRuns: 100 }
  )
})

const tokenArb = fc
  .array(fc.constantFrom(...'abzAZ09_-'.split('')), {
    minLength: 1,
    maxLength: 24,
  })
  .map((characters) => characters.join(''))

await test('서버 오류 메시지는 제어 문자를 지우고 Bearer 자격증명을 가린다', async () => {
  const messageOf = (message) =>
    providerOf({
      row: () => fixtureOf(sha),
      mergeReply: { stdout: JSON.stringify({ message }), stderr: 'HTTP/2 403 Forbidden\n', exitCode: 0 },
    })
  await fc.assert(
    fc.asyncProperty(fc.string(), async (message) => {
      const { provider } = messageOf(message)
      const result = await provider.merge(ref, { method: 'merge', headSha: sha }, signal())
      assert.equal(result.code, 'failed')
      assert.match(result.message, /^HTTP 403(?:: |$)/u)
      assert.ok(!Array.from(result.message).some((character) => character < ' ' || character === '\u007f'))
    }),
    { numRuns: 100 }
  )
  await fc.assert(
    fc.asyncProperty(tokenArb, async (token) => {
      const { provider } = messageOf(`Denied Bearer ${token}`)
      const result = await provider.merge(ref, { method: 'merge', headSha: sha }, signal())
      assert.equal(result.message, 'HTTP 403: Denied Bearer [redacted]')
    }),
    { numRuns: 100 }
  )
})

await test('fetch는 잘못된 API 값을 성공으로 바꾸지 않고 실패 항목으로 정규화한다', async () => {
  const invalid = fc.constantFrom(
    (row) => ({ ...row, additions: -1 }),
    (row) => ({ ...row, additions: 1.5 }),
    (row) => ({ ...row, deletions: 'many' }),
    (row) => ({ ...row, state: 'weird' }),
    (row) => ({ ...row, merged: 'yes' }),
    (row) => ({ ...row, updated_at: 'not-a-date' }),
    (row) => ({ ...row, title: 42 }),
    (row) => ({ ...row, head: { sha: 'short' } })
  )
  await fc.assert(
    fc.asyncProperty(invalid, async (mutate) => {
      const { provider } = providerOf({ row: () => mutate(fixtureOf(sha)) })
      const values = [...(await provider.fetch([ref], signal())).values()]
      assert.equal(values.length, 1)
      assert.equal(values[0].code, 'unavailable')
    }),
    { numRuns: 50 }
  )
})

const pullRowArb = fc.record({
  number: fc.oneof(
    fc.nat({ max: Number.MAX_SAFE_INTEGER }),
    fc.constant(0),
    fc.constant(-1),
    fc.constant(1.5),
    fc.string()
  ),
  head: fc.oneof(
    fc.constant(undefined),
    fc.record({
      ref: fc.string(),
      repo: fc.oneof(fc.constant(undefined), fc.record({ full_name: fc.string() })),
    })
  ),
  base: fc.oneof(
    fc.constant(undefined),
    fc.record({ repo: fc.oneof(fc.constant(undefined), fc.record({ full_name: fc.string() })) })
  ),
})

await test('findByHead는 기본 브랜치면 조회하지 않고 head·base 저장소와 양의 안전한 번호가 맞는 행만 순서대로 돌려준다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.string(),
      fc.string(),
      fc.array(pullRowArb, { maxLength: 5 }),
      async (defaultBranch, branch, rows) => {
        const calls = []
        const run = async (args, abort) => {
          abort.throwIfAborted()
          calls.push(args)
          if (args[0] === 'login')
            return { exitCode: 0, stdout: JSON.stringify([{ name: 'account', url: `https://${host}` }]), stderr: '' }
          const endpoint = args.at(-1).split('/api/v1/')[1]
          const payload = endpoint.includes('/pulls?')
            ? endpoint.includes('page=1')
              ? rows
              : []
            : { default_branch: defaultBranch }
          return { exitCode: 0, stdout: JSON.stringify(payload), stderr: 'HTTP/2 200 OK\n' }
        }
        const provider = new Provider(run, [host], 65536)
        const result = await provider.findByHead(ref.repository, branch, signal())
        const expected =
          defaultBranch === branch
            ? []
            : rows
                .filter(
                  (row) =>
                    row.head?.ref === branch &&
                    row.head?.repo?.full_name === `${ref.repository.owner}/${ref.repository.name}` &&
                    row.base?.repo?.full_name === `${ref.repository.owner}/${ref.repository.name}` &&
                    Number.isSafeInteger(row.number) &&
                    row.number > 0
                )
                .map((row) => ({ repository: ref.repository, number: row.number }))
        assert.deepEqual(result, expected)
        if (defaultBranch === branch) assert.ok(!calls.some((args) => args.at(-1).includes('/pulls?')))
      }
    ),
    { numRuns: 100 }
  )
})

await test('PR 정체성이 맞지 않는 응답에서는 검사 목록을 읽지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.constant(8), fc.constant(0), fc.string()),
      fc.oneof(fc.constant('https://elsewhere.example/owner/repo/pulls/7'), fc.string()),
      async (number, htmlUrl) => {
        fc.pre(number !== ref.number || htmlUrl !== `https://${host}/owner/repo/pulls/7`)
        const { calls, provider } = providerOf({ row: () => fixtureOf(sha, { number, html_url: htmlUrl }) })
        const result = await provider.fetchChecks(ref, signal())
        assert.equal(result.code, 'unavailable')
        assert.ok(!calls.some((args) => args.at(-1).includes('/statuses/')))
      }
    ),
    { numRuns: 100 }
  )
})
