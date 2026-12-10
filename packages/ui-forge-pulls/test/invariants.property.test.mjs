import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { readChanges } from '../src/changes.ts'
import { completeChecks, mergeMethods } from '../src/github-merge.ts'
import { splitMarkdownSections } from '../src/markdown-sections.ts'
import { pullRequestUrl } from '../src/pull-request-links.ts'

const encoder = new TextEncoder()
const byteLength = (value) => encoder.encode(value).length

// pull-request-links.ts: the parser is total over arbitrary text, and an
// accepted URL is already normalized (so normalization is idempotent) and
// never carries query, fragment, or credentials.
await test('PR 링크 정규화는 임의 문자열에서 예외 없이 정규화된 URL 또는 undefined만 반환한다', () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (value) => {
      const result = pullRequestUrl(value)
      if (result === undefined) return
      const url = new URL(result)
      assert.equal(url.username, '')
      assert.equal(url.password, '')
      assert.equal(url.search, '')
      assert.equal(url.hash, '')
      assert.equal(pullRequestUrl(result), result)
    }),
    { numRuns: 200 }
  )
})

await test('PR·MR 링크는 하위 경로와 쿼리를 제거하고 마지막 숫자 ID만 남긴다', () => {
  const segment = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,7}$/)
  const ownerPath = fc.array(segment, { minLength: 1, maxLength: 3 })
  const kind = fc.constantFrom('pull', 'pulls', 'merge_requests')
  const suffix = fc.constantFrom('', '/files', '/commits', '/checks', '/diffs', '/files#discussion_r1', '?diff=split')
  fc.assert(
    fc.property(ownerPath, kind, fc.integer({ min: 1, max: 1_000_000 }), suffix, (parts, kind, number, suffix) => {
      const separator = kind === 'merge_requests' ? '/-/' : '/'
      const href = `https://forge.example/${parts.join('/')}${separator}${kind}/${number}${suffix}`
      const result = pullRequestUrl(href)
      if (kind !== 'merge_requests' && parts.length < 2) {
        assert.equal(result, undefined)
        return
      }
      assert.ok(result !== undefined)
      assert.ok(result.endsWith(`/${kind}/${number}`))
      assert.equal(pullRequestUrl(result), result)
    }),
    { numRuns: 100 }
  )
})

// markdown-sections.ts: sections are a contiguous partition of the document,
// so walking them in order and re-joining heading + content restores the input
// byte for byte, and every definition is a substring of the source.
const markdown = fc.oneof(
  fc.string({ maxLength: 200 }),
  fc
    .array(
      fc.constantFrom(
        '# 제목\n',
        '## 소제목\n',
        '### 깊이\n',
        '본문 문단\n',
        '- 목록\n',
        '```\n코드\n```\n',
        '[링크]: https://example.com\n',
        '[^1]: 각주\n',
        '\n'
      ),
      { maxLength: 20 }
    )
    .map((parts) => parts.join(''))
)

await test('마크다운 분할은 소개·제목·본문을 문서 순서대로 이어 붙이면 원문을 복원한다', () => {
  fc.assert(
    fc.property(markdown, (text) => {
      const { introduction, sections, definitions } = splitMarkdownSections(text)
      const flatten = (items) => items.flatMap((section) => [section, ...flatten(section.children)])
      assert.equal(
        introduction +
          flatten(sections)
            .map((s) => s.heading + s.content)
            .join(''),
        text
      )
      for (const definition of definitions.split('\n\n').filter(Boolean)) assert.ok(text.includes(definition))
    }),
    { numRuns: 50 }
  )
})

// changes.ts: the reader is total, bounds every rendered field, and a failed
// read is never interpreted as a partial-but-complete change set.
const githubRead = fc.record({
  files: fc.oneof(
    fc.jsonValue(),
    fc.array(fc.record({ path: fc.oneof(fc.string(), fc.jsonValue()) }), { maxLength: 5 })
  ),
  changedFiles: fc.jsonValue(),
  diff: fc.oneof(fc.string(), fc.jsonValue()),
})

await test('변경 읽기는 임의의 CLI 응답에서 예외 없이 상한 안의 결과만 반환한다', async () => {
  await fc.assert(
    fc.asyncProperty(githubRead, async (response) => {
      const result = await readChanges({
        provider: 'github',
        github: async () => response,
        gitlab: async () => response,
        forge: async () => response,
      })
      assert.ok(result.files.length <= 100)
      assert.ok(byteLength(result.diff) <= 1_000_000)
      assert.ok(!result.diff.includes('\0'))
      for (const file of result.files) {
        assert.ok(file.path.length > 0 && file.path.length <= 4096)
        assert.ok(!file.path.includes('\0'))
      }
      if (!result.complete) assert.deepEqual(result, { files: [], diff: '', complete: false })
      if (result.complete && result.files.length > 0) assert.notEqual(result.diff, '')
    }),
    { numRuns: 50 }
  )
})

// github-merge.ts: arbitrary provider payloads never throw, and a positive
// answer only comes from a payload pinned to the requested SHA.
await test('검사 완전성 판정은 임의의 응답에서 예외 없이 요청 SHA에 고정된 응답만 참으로 인정한다', () => {
  fc.assert(
    fc.property(fc.jsonValue(), fc.string(), (value, sha) => {
      const complete = completeChecks(value, sha)
      if (complete) {
        assert.equal(value.data.repository.pullRequest.headRefOid, sha)
        assert.equal(value.data.repository.pullRequest.commits.nodes[0].commit.oid, sha)
      }
    }),
    { numRuns: 200 }
  )
})

const item = fc.record({
  url: fc.string(),
  number: fc.integer(),
  headSha: fc.string(),
  source: fc.string(),
  target: fc.string(),
})

await test('병합 방식 목록은 임의의 스냅샷에서도 알려진 방식만 포함하고 스냅샷이 허용한 방식의 부분집합이다', () => {
  fc.assert(
    fc.property(fc.jsonValue(), item, (snapshot, request) => {
      const methods = mergeMethods(snapshot, request)
      for (const method of methods) assert.ok(['merge', 'squash', 'rebase'].includes(method))
      if (methods.length > 0) {
        assert.equal(snapshot.url, request.url)
        assert.equal(snapshot.headSha, request.headSha)
        assert.ok(snapshot.mergeMethods.includes(methods[0]))
      }
    }),
    { numRuns: 200 }
  )
})

// Counterexample found while checking that the filtered list is a set: the
// provider's method list is passed through without deduplication.
await test(
  '병합 방식 목록은 같은 방식을 중복해서 포함하지 않는다',
  { todo: '반례: 스냅샷이 중복 방식을 허용하면 결과에도 중복이 남는다' },
  () => {
    const snapshot = {
      url: 'https://github.com/team/project/pull/1',
      ref: { repository: { forge: 'github' }, number: 1 },
      headSha: 'a'.repeat(40),
      headBranch: 'feature',
      baseBranch: 'main',
      state: 'open',
      draft: false,
      mergeReady: true,
      mergeability: 'mergeable',
      checksTruncated: false,
      checksRollup: 'none',
      reviewDecision: 'none',
      checks: [],
      mergeMethods: ['merge', 'merge'],
    }
    const methods = mergeMethods(snapshot, {
      url: snapshot.url,
      number: 1,
      headSha: snapshot.headSha,
      source: 'feature',
      target: 'main',
    })
    assert.deepEqual(methods, ['merge'])
  }
)
