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

/** 40자 또는 64자 소문자 hex SHA. */
const shaArb = fc
  .tuple(
    fc.constantFrom(40, 64),
    fc.array(fc.constantFrom(...'0123456789abcdef'.split('')), { minLength: 64, maxLength: 64 })
  )
  .map(([length, characters]) => characters.join('').slice(0, length))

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

/** tea를 실행하지 않고 정해진 응답만 돌려주는 runner. */
function providerOf({ checks = [], patch = 'patch', row = () => fixtureOf(sha) } = {}) {
  const calls = []
  const run = async (args, abort) => {
    abort.throwIfAborted()
    calls.push(args)
    if (args[0] === 'login')
      return { exitCode: 0, stdout: JSON.stringify([{ name: 'account', url: `https://${host}` }]), stderr: '' }
    const endpoint = args.at(-1).split('/api/v1/')[1]
    const stderr = 'HTTP/2 200 OK\n'
    if (endpoint.endsWith('.diff')) return { exitCode: 0, stdout: patch, stderr }
    if (endpoint.includes('/statuses/'))
      return { exitCode: 0, stdout: JSON.stringify(endpoint.includes('page=1') ? checks : []), stderr }
    return { exitCode: 0, stdout: JSON.stringify(row(endpoint)), stderr }
  }
  return { calls, provider: new Provider(run, [host], 65536) }
}

// b40eda5: diff는 요청한 head SHA를 고정하고, PR 정체성을 확인한 뒤에만 patch를 읽는다.
await test('diff는 40·64자 SHA와 대소문자에 관계없이 같은 head를 고정하고 patch를 한 번만 읽는다', async () => {
  await fc.assert(
    fc.asyncProperty(shaArb, async (head) => {
      for (const requested of [head, head.toUpperCase()]) {
        const { calls, provider } = providerOf({ row: () => fixtureOf(head) })
        assert.equal(await provider.diff(ref, requested, signal()), 'patch')
        assert.equal(calls.filter((args) => args.at(-1).endsWith('.diff')).length, 1)
      }
    }),
    { numRuns: 50 }
  )
})

await test('diff는 PR head가 요청과 다르면 stale을 돌려주고 patch를 읽지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(shaArb, shaArb, async (actual, requested) => {
      fc.pre(actual.toLowerCase() !== requested.toLowerCase())
      const { calls, provider } = providerOf({ row: () => fixtureOf(actual) })
      assert.deepEqual(await provider.diff(ref, requested, signal()), {
        code: 'stale',
        message: 'Head commit changed',
      })
      assert.ok(!calls.some((args) => args.at(-1).endsWith('.diff')))
    }),
    { numRuns: 50 }
  )
})

await test('diff는 잘못된 SHA를 명령 실행 전에 거부하고 유효한 base 읽기는 unsupported로 답한다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.string(), async (raw) => {
      fc.pre(!/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(raw))
      const { calls, provider } = providerOf()
      assert.equal((await provider.diff(ref, raw, signal())).code, 'unavailable')
      assert.equal(calls.length, 0)
    }),
    { numRuns: 50 }
  )
  await fc.assert(
    fc.asyncProperty(shaArb, shaArb, async (head, base) => {
      const { calls, provider } = providerOf()
      assert.equal((await provider.diff(ref, head, signal(), base)).code, 'unsupported')
      assert.equal(calls.length, 0)
    }),
    { numRuns: 50 }
  )
})

const checkStateArb = fc.constantFrom('pending', 'success', 'failure', 'error')
const rowArb = fc.record({
  title: fc.string(),
  state: fc.constantFrom('open', 'closed'),
  merged: fc.boolean(),
  draft: fc.boolean(),
  mergeable: fc.constantFrom(true, false, undefined),
  additions: fc.nat(),
  deletions: fc.nat(),
  checks: fc.array(checkStateArb, { maxLength: 3 }),
})
const wipTitle = (title) => /^\s*(?:\[WIP\]|WIP:|Draft:)/i.test(title)

// b40eda5: 새 ForgeProvider 계약의 선택 필드를 채우고 파생 상태를 일관되게 계산한다.
await test('fetchChecks는 계약의 기본 필드를 채우고 mergeReady와 검사 요약을 행에서 파생한다', async () => {
  await fc.assert(
    fc.asyncProperty(rowArb, async (row) => {
      const { provider } = providerOf({
        checks: row.checks.map((state) => ({ context: 'build', state })),
        row: () => fixtureOf(sha, row),
      })
      const snapshot = await provider.fetchChecks(ref, signal())
      const draft = row.draft || wipTitle(row.title)
      assert.equal(snapshot.mergeReady, row.state === 'open' && !row.merged && !draft && row.mergeable !== false)
      assert.equal(
        snapshot.mergeability,
        row.mergeable === true ? 'mergeable' : row.mergeable === false ? 'conflicting' : 'unknown'
      )
      assert.equal(
        snapshot.checksRollup,
        row.checks.length === 0
          ? 'none'
          : row.checks.some((state) => state === 'failure' || state === 'error')
            ? 'failure'
            : row.checks.includes('pending')
              ? 'pending'
              : 'success'
      )
      assert.deepEqual(snapshot.mergeMethods, ['merge', 'squash', 'rebase'])
      assert.deepEqual(snapshot.branchUpdates, [])
      assert.deepEqual(snapshot.reviewers, [])
      assert.deepEqual(snapshot.closingIssues, [])
      assert.equal(snapshot.reviewersTruncated, true)
      assert.equal(snapshot.threadsTruncated, true)
      assert.equal(snapshot.closingIssuesTruncated, true)
      assert.equal(snapshot.canRequestReviews, false)
      assert.equal(snapshot.canRerunChecks, false)
      assert.equal(snapshot.checksTruncated, false)
      assert.equal(snapshot.unresolvedThreads, 0)
      assert.ok(snapshot.checks.every((check) => check.rerun === null))
    }),
    { numRuns: 50 }
  )
})
