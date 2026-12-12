import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { before, describe } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import * as plugin from '../dist/index.js'

const owner = { principal: { kind: 'owner' }, interactions: 'answer' }
const sha = 'a'.repeat(40)
const details = {
  body: 'Description <script>text only</script>',
  headSha: sha,
  comments: [{ author: 'bob', body: 'Comment', url: 'https://github.com/team/project/pull/17#issuecomment-1' }],
  reviews: [{ author: 'carol', body: 'Review', state: 'COMMENTED' }],
}
const github = {
  number: 17,
  title: 'A <request> & title',
  url: 'https://github.com/team/project/pull/17',
  author: { login: 'alice' },
  headRefName: 'feat/sidebar',
  baseRefName: 'release',
  isDraft: true,
  state: 'OPEN',
  headRepository: { nameWithOwner: 'team/project' },
}

// Every fixture only needs an initialized repository with the current branch;
// one template is copied instead of running git once per test.
let gitTemplate
before(() => {
  gitTemplate = mkdtempSync(join(tmpdir(), 'dsh-pr-template-'))
  execFileSync('git', ['init', '-b', 'feat/sidebar'], { cwd: gitTemplate, stdio: 'ignore' })
})
process.on('exit', () => {
  if (gitTemplate !== undefined) rmSync(gitTemplate, { recursive: true, force: true })
})

async function fixture(
  t,
  remote = 'git@github.com:team/project.git',
  provider = 'auto',
  loginUrl = 'https://forge.example:3443/git'
) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-pr-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  const git = (...args) =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  cpSync(gitTemplate, dir, { recursive: true })
  git('remote', 'add', 'origin', remote)
  let rows = github,
    exitCode = 0,
    missing = false,
    httpStatus = 200,
    fileCount = 1,
    stallChanges = false
  const calls = []
  let dispatch
  const defaultDispatch = (args) => {
    if (args[0] === 'login')
      return [
        { name: 'default', url: 'https://other.invalid', ssh_host: 'other.invalid' },
        { name: 'work', url: loginUrl, ssh_host: new URL(loginUrl).host },
      ]
    const forgeUrl = args.find((arg) => arg.startsWith(`${loginUrl}/api/v1/`))
    if (forgeUrl) {
      const endpoint = forgeUrl.slice(`${loginUrl}/api/v1/`.length)
      if (args.includes('POST')) return { id: 9, commit_id: sha, stale: false, dismissed: false }
      if (new URL(forgeUrl).searchParams.get('page') > 1) return []
      if (/\/pulls\?/.test(endpoint)) return rows ? [rows] : []
      if (/\/pulls\/\d+$/.test(endpoint)) return rows
      if (endpoint.includes('/files?')) return endpoint.includes('page=1') ? [{ filename: 'src/example.ts' }] : []
      if (endpoint.endsWith('.diff')) return 'diff --git a/src/example.ts b/src/example.ts\n+hello\n'
      if (endpoint.includes('/reviews?'))
        return [
          {
            id: 3,
            user: { login: 'carol' },
            body: 'Reviewed',
            state: 'APPROVED',
            commit_id: sha,
            official: true,
            stale: false,
            dismissed: false,
          },
        ]
      if (endpoint.endsWith('/comments'))
        return [{ id: 4, user: { login: 'bob' }, body: 'Comment', html_url: `${rows.html_url}#issuecomment-4` }]
      return { full_name: 'team/project' }
    }
    if (args[0] === 'pr' && args[1] === 'diff') return 'diff --git a/src/example.ts b/src/example.ts\n+hello\n'
    if ((args[1] === 'view' && !args.includes('--repo')) || args[1] === 'list') return rows
    if (args[1] === 'view' && args[0] === 'pr')
      return rows === null
        ? null
        : {
            ...rows,
            body: details.body,
            headRefOid: sha,
            changedFiles: 1,
            files: [{ path: 'src/example.ts' }],
            comments: [{ author: { login: 'bob' }, body: 'Comment', url: details.comments[0].url }],
            reviews: [{ author: { login: 'carol' }, body: 'Review', state: 'COMMENTED' }],
          }
    if (args[1] === 'view' && args[0] === 'mr')
      return {
        ...rows[0],
        description: 'GitLab body',
        sha,
      }
    const endpoint = args.find((arg) => arg.startsWith('projects/')) ?? ''
    if (endpoint.endsWith('/changes'))
      return {
        overflow: false,
        changes: [{ old_path: 'src/example.ts', new_path: 'src/example.ts', diff: '@@ -1 +1 @@\n+hello' }],
      }
    if (endpoint.endsWith('/approvals')) return { approved: true, approved_by: [{ user: { username: 'carol' } }] }
    if (endpoint.includes('/notes?')) return [{ id: 5, author: { username: 'bob' }, body: 'MR comment', system: false }]
    return { completed: true }
  }
  await ctx.plugin(Connection)
  await ctx.plugin(SubprocessLocal)
  // Native process-range ownership polls the whole /proc table on Linux; the
  // tests never exercise containment, so the POSIX fallback owner keeps every
  // spawn's exit observable without that polling.
  ctx.subprocess.internals.platform = 'darwin'
  const spawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  const resolve = ctx.subprocess.resolveExecutable.bind(ctx.subprocess)
  ctx.subprocess.resolveExecutable = async (command, env, signal) => {
    if (command !== 'git' && missing) throw new Error('not installed')
    return command === 'git' ? resolve(command, env, signal) : command
  }
  // The forge CLIs are controlled handles rather than spawned processes: these
  // tests verify the plugin's argv construction, response parsing, and error
  // mapping, while the real subprocess seam is covered by read-limits.test.mjs
  // and by dsh itself. Git stays a real process so repository state is genuine.
  const cliHandle = (stdout, stderr, code) => ({
    done: new Promise((resolveDone) => setImmediate(() => resolveDone({ exitCode: code, signal: null }))),
    collected: {
      stdout: { readFrom: () => ({ text: stdout, nextOffset: stdout.length, lossy: false }) },
      stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) },
    },
    terminate() {},
    waitForExit: async () => true,
  })
  ctx.subprocess.spawn = (spec) => {
    if (['gh', 'glab', 'tea'].includes(spec.argv[0])) {
      calls.push(spec)
      const args = spec.argv.slice(1)
      if (stallChanges && args[0] === 'pr' && args[1] === 'diff')
        return {
          ...cliHandle('', '', null),
          done: new Promise((resolveDone) => {
            // Keep the event loop alive: the deadline is an unref'd
            // AbortSignal.timeout and a real child would hold the loop open.
            const keepAlive = setInterval(() => {}, 1000)
            const abort = () => {
              clearInterval(keepAlive)
              resolveDone({ exitCode: null, signal: 'SIGTERM' })
            }
            if (spec.signal.aborted) abort()
            else spec.signal.addEventListener('abort', abort, { once: true })
          }),
        }
      const value = dispatch ? dispatch(args, defaultDispatch) : defaultDispatch(args)
      const stdout = value instanceof Error ? '' : typeof value === 'string' ? value : JSON.stringify(value)
      const stderr =
        value instanceof Error
          ? value.message
          : spec.argv[0] === 'tea' && args[0] === 'api'
            ? `HTTP/1.1 ${httpStatus} Test\n${args.some((arg) => arg.includes('/files?')) && fileCount !== null ? `X-Total-Count: ${fileCount}\n` : ''}`
            : ''
      return cliHandle(stdout, stderr, value instanceof Error ? 1 : exitCode)
    }
    return spawn(spec)
  }
  ctx.provide('workingDirectory', { get: () => dir })
  const inspections = []
  const activations = []
  const closes = []
  ctx.provide('sessionController', {
    resolveAgent: async (id) => {
      activations.push(id)
      return ['test', 'test2'].includes(id) ? { agent: { session: {} } } : { error: { code: 'missing' } }
    },
  })
  ctx.provide('sessionPersistence', {
    open: async (id, access, { signal }) => {
      assert.equal(access, 'read')
      signal.throwIfAborted()
      inspections.push(id)
      if (id !== 'test') throw new Error('missing')
      return {
        header: { version: SESSION_FORMAT_VERSION, id, cwd: dir, createdAt: 0, isSeeded: false },
        inheritedEventCount: 0,
        read: async (start, end, options) => {
          assert.equal(start, undefined)
          assert.equal(end, undefined)
          assert.equal(options.signal, signal)
          signal.throwIfAborted()
          return { events: [] }
        },
        close: async () => {
          closes.push(id)
        },
      }
    },
  })
  const prepared = []
  ctx.provide('sessions', {
    get: () => undefined,
    prepare: (data, options) => {
      prepared.push({ id: data.header.id, mode: options.mode, seq: data.seq })
      return { id: data.header.id }
    },
  })
  let mode = 'danger-full-access'
  const confined = []
  ctx.provide('sandbox', {
    confine: async (argv) => {
      confined.push(argv)
      return { argv }
    },
  })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode }) })
  let bindings = []
  const parseRef = (value) => {
    const url = new URL(value)
    const match = url.pathname.match(
      /^(.*)\/(?:pull|pulls|-\/merge_requests)\/([1-9]\d*)(?:\/(?:files|commits|checks))?\/?$/
    )
    if (!match) return undefined
    const parts = match[1].replace(/^\//, '').split('/')
    const family =
      provider === 'auto'
        ? url.hostname === 'github.com'
          ? 'github'
          : url.hostname === 'gitlab.com'
            ? 'gitlab'
            : undefined
        : provider
    if (!family) return undefined
    return {
      repository: { forge: family, host: url.host, owner: parts.slice(0, -1).join('/'), name: parts.at(-1) },
      number: Number(match[2]),
    }
  }
  const refUrl = (ref) =>
    `${ref.repository.host === 'github.com' || ref.repository.host === 'gitlab.com' ? 'https' : new URL(loginUrl).protocol.slice(0, -1)}://${ref.repository.host}/${ref.repository.owner}/${ref.repository.name}/${ref.repository.forge === 'github' ? 'pull' : ref.repository.forge === 'gitlab' ? '-/merge_requests' : 'pulls'}/${ref.number}`
  ctx.provide('forgeSession', { changeRequests: () => bindings })
  let forgeStatus
  ctx.provide('forge', {
    fetchChecks: async () => forgeStatus ?? { code: 'unavailable' },
    repositoryFromRemote: () => ({ forge: provider === 'auto' ? 'github' : provider }),
    changeRequestFromUrl: parseRef,
    changeRequestUrl: refUrl,
  })
  await ctx.plugin(plugin, { provider })
  const handler = ctx.connection.createSharedFetchHandler('/api')
  const rpc = async (peer = owner, sessionId = 'test', action, requestUrl, summary = false) => {
    const method =
      action === undefined ? 'dungsil-forge-pulls/pull-requests/list' : 'dungsil-forge-pulls/pull-requests/action'
    const response = await handler.fetch(
      new Request(`http://localhost/api/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'client-request',
          rpcId: 'test',
          method,
          payload:
            action === undefined ? { sessionId, summary, ...(requestUrl === undefined ? {} : { requestUrl }) } : action,
        }),
      }),
      peer
    )
    return response.status === 200 ? (await response.json()).result : { status: response.status }
  }
  return {
    rpc,
    bind: (url) => {
      bindings = [{ url, ref: parseRef(url), update: null }]
    },
    inspections,
    activations,
    closes,
    prepared,
    ctx,
    summary: (peer = owner, requestUrl) => rpc(peer, 'test', undefined, requestUrl, true),
    lookup: (requestUrl, peer = owner) => rpc(peer, 'test', undefined, requestUrl),
    action: (input = {}, peer = owner) =>
      rpc(peer, 'test', { sessionId: 'test', requestUrl: github.url, headSha: sha, action: 'approve', ...input }),
    calls,
    status: (value) => {
      forgeStatus = value
    },
    ref: parseRef,
    confined,
    confine: () => {
      mode = 'workspace-write'
    },
    dispatch: (value) => {
      dispatch = value
    },
    httpStatus: (value) => {
      httpStatus = value
    },
    fileCount: (value) => {
      fileCount = value
    },
    stallChanges: () => {
      stallChanges = true
    },
    git,
    setRows: (value) => {
      rows = value
    },
    fail: () => {
      exitCode = 1
    },
    missing: () => {
      missing = true
    },
  }
}

const readyStatus = (f) => ({
  ref: f.ref(github.url),
  url: github.url,
  number: 17,
  headSha: sha,
  headBranch: github.headRefName,
  baseBranch: github.baseRefName,
  state: 'open',
  draft: false,
  mergeReady: true,
  mergeability: 'mergeable',
  checksTruncated: false,
  checksRollup: 'none',
  reviewDecision: 'none',
  checks: [],
  mergeMethods: ['merge', 'squash', 'rebase'],
})
const readyChecks = () => ({
  data: {
    repository: {
      pullRequest: { headRefOid: sha, commits: { nodes: [{ commit: { oid: sha, statusCheckRollup: null } }] } },
    },
  },
})
const mergeInput = { action: 'merge', strategy: 'merge', branch: github.headRefName, target: github.baseRefName }

await test('GitHub 병합은 허용된 방식과 확인한 SHA로 REST PUT을 한 번만 보낸다', async (t) => {
  for (const strategy of ['merge', 'squash', 'rebase']) {
    await t.test(`${strategy} 방식은 SHA 조건부 요청을 보낸다`, async (t) => {
      const f = await fixture(t)
      f.setRows({ ...github, isDraft: false })
      f.status(readyStatus(f))
      f.dispatch((args, fallback) =>
        args.includes('graphql') ? readyChecks() : args.includes('PUT') ? { merged: true } : fallback(args)
      )
      const result = await f.action({ ...mergeInput, strategy })
      assert.equal(result.ok, true)
      const writes = f.calls.filter((call) => call.argv.includes('PUT'))
      assert.equal(writes.length, 1)
      assert.ok(writes[0].argv.includes(`sha=${sha}`))
      assert.ok(writes[0].argv.includes(`merge_method=${strategy}`))
      assert.ok(!f.calls.some((call) => call.argv.includes('--auto')))
    })
  }
})

await test('실패한 이전 검사와 성공한 최신 재실행이 공존해도 provider가 성공으로 집계하면 병합한다', async (t) => {
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status({ ...readyStatus(f), checksRollup: 'success', checks: [{ state: 'success' }] })
  const response = readyChecks()
  response.data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup = {
    state: 'SUCCESS',
    contexts: {
      pageInfo: { hasNextPage: false },
      nodes: [
        { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' },
        { __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' },
      ],
    },
  }
  f.dispatch((args, fallback) =>
    args.includes('graphql') ? response : args.includes('PUT') ? { merged: true } : fallback(args)
  )
  assert.equal((await f.action(mergeInput)).ok, true)
  assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 1)
})

await test('검사 대상 커밋 SHA가 표시된 head SHA와 다르면 병합하지 않는다', async (t) => {
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status(readyStatus(f))
  const response = readyChecks()
  response.data.repository.pullRequest.commits.nodes[0].commit.oid = 'b'.repeat(40)
  f.dispatch((args, fallback) => (args.includes('graphql') ? response : fallback(args)))
  assert.equal((await f.action(mergeInput)).ok, false)
  assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 0)
})

await test('검사 rollup이 대기 중이면 성공한 provider 상태에도 병합하지 않는다', async (t) => {
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status(readyStatus(f))
  const response = readyChecks()
  response.data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup = {
    state: 'PENDING',
    contexts: { pageInfo: { hasNextPage: false }, nodes: [{ __typename: 'CheckRun' }] },
  }
  f.dispatch((args, fallback) => (args.includes('graphql') ? response : fallback(args)))
  assert.equal((await f.action(mergeInput)).ok, false)
  assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 0)
})

await test('서로 다른 세션의 같은 PR 병합은 동시 쓰기를 차단한다', async (t) => {
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status(readyStatus(f))
  f.dispatch((args, fallback) =>
    args.includes('graphql') ? readyChecks() : args.includes('PUT') ? { merged: true } : fallback(args)
  )
  const results = await Promise.all([f.action(mergeInput), f.action({ ...mergeInput, sessionId: 'test2' })])
  assert.equal(results.filter((result) => result.ok).length, 1)
  assert.equal(results.find((result) => !result.ok).error.code, 'action_failed')
  assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 1)
})

await test('서로 다른 세션의 같은 PR 리뷰는 병합 잠금 때문에 차단되지 않는다', async (t) => {
  const f = await fixture(t)
  const comment = { action: 'comment', body: 'Review' }
  const results = await Promise.all([f.action(comment), f.action({ ...comment, sessionId: 'test2' })])
  assert.equal(results.filter((result) => result.ok).length, 2)
  assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, 2)
})

await test('명시적 PR 조회는 원래 표시 브랜치를 유지하고 병합용 체크아웃 브랜치를 별도로 기록한다', async (t) => {
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status(readyStatus(f))
  f.dispatch((args, fallback) => (args.includes('graphql') ? readyChecks() : fallback(args)))
  f.git('checkout', '-b', 'another-local-branch')
  f.bind(github.url)
  const summary = await f.summary()
  const full = await f.rpc()
  assert.equal(summary.value.branch, github.headRefName)
  assert.equal(summary.value.checkoutBranch, undefined)
  assert.equal(full.value.branch, github.headRefName)
  assert.equal(full.value.checkoutBranch, 'another-local-branch')
  assert.deepEqual(full.value.request.mergeMethods, ['merge', 'squash', 'rebase'])
})

await test('불완전하거나 차단된 상태와 오래된 브랜치는 병합하지 않는다', async (t) => {
  for (const patch of [
    { checksTruncated: true },
    { mergeReady: false },
    { mergeability: 'unknown' },
    { reviewDecision: 'review-required' },
    { checksRollup: 'pending' },
    { draft: true },
    { state: 'closed' },
    { headSha: 'b'.repeat(40) },
    { mergeMethods: ['squash'] },
    { ref: undefined },
    { reviewDecision: 'changes-requested' },
    { checksRollup: 'failure' },
  ]) {
    const f = await fixture(t)
    f.setRows({ ...github, isDraft: false })
    f.status({ ...readyStatus(f), ...patch })
    f.dispatch((args, fallback) => (args.includes('graphql') ? readyChecks() : fallback(args)))
    assert.equal((await f.action(mergeInput)).ok, false)
    assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 0)
  }
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status(readyStatus(f))
  f.dispatch((args, fallback) => (args.includes('graphql') ? readyChecks() : fallback(args)))
  assert.equal((await f.action({ ...mergeInput, branch: 'old' })).ok, false)
  const retargeted = await f.action({ ...mergeInput, target: 'previous-base' })
  assert.equal(retargeted.error.code, 'stale_request')
  assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 0)
})

await test('알 수 없거나 잘린 검사 컨텍스트와 불명확한 쓰기 결과는 재전송하지 않는다', async (t) => {
  for (const contexts of [
    { pageInfo: { hasNextPage: true }, nodes: [] },
    { pageInfo: { hasNextPage: false }, nodes: [{ __typename: 'Unknown' }] },
  ]) {
    const f = await fixture(t)
    f.setRows({ ...github, isDraft: false })
    f.status(readyStatus(f))
    const response = readyChecks()
    response.data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup = { state: 'SUCCESS', contexts }
    f.dispatch((args, fallback) => (args.includes('graphql') ? response : fallback(args)))
    assert.equal((await f.action(mergeInput)).ok, false)
    assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 0)
  }
  const f = await fixture(t)
  f.setRows({ ...github, isDraft: false })
  f.status(readyStatus(f))
  f.dispatch((args, fallback) =>
    args.includes('graphql') ? readyChecks() : args.includes('PUT') ? new Error('lost response') : fallback(args)
  )
  assert.equal((await f.action(mergeInput)).ok, false)
  assert.equal(f.calls.filter((call) => call.argv.includes('PUT')).length, 1)
  const rejected = await fixture(t)
  rejected.setRows({ ...github, isDraft: false })
  rejected.status(readyStatus(rejected))
  rejected.dispatch((args, fallback) =>
    args.includes('graphql') ? readyChecks() : args.includes('PUT') ? { merged: false } : fallback(args)
  )
  assert.equal((await rejected.action(mergeInput)).ok, false)
  assert.equal(rejected.calls.filter((call) => call.argv.includes('PUT')).length, 1)
})

// Each test owns its repository, Cordis context and CLI responses.
await describe('PR RPC는 조회와 변경 계약을 유지한다', { concurrency: 4 }, async () => {
  await test('세션에 연결된 PR은 리모트가 없어도 provider와 저장소를 바인딩에서 읽는다', async (t) => {
    const f = await fixture(t)
    f.bind(github.url)
    f.git('remote', 'remove', 'origin')
    const result = await f.rpc()
    assert.equal(result.ok, true)
    assert.equal(result.value.request.url, github.url)
    assert.equal(result.value.branch, github.headRefName)
    assert.ok(f.calls.every((call) => call.argv[1] !== 'pr' || call.argv[2] !== 'view' || call.argv.includes('--repo')))
  })

  await test('콜드 세션의 PR 조회는 Agent를 활성화하지 않고 저장된 세션만 읽는다', async (t) => {
    const f = await fixture(t)
    assert.equal((await f.summary()).ok, true)
    assert.equal((await f.rpc()).ok, true)
    assert.deepEqual(f.inspections, ['test', 'test'])
    assert.deepEqual(f.activations, [])
    assert.deepEqual(f.closes, ['test', 'test'])
    assert.deepEqual(f.prepared, [
      { id: 'test', mode: 'restore', seq: 0 },
      { id: 'test', mode: 'restore', seq: 0 },
    ])
  })

  await test('sessionData 서비스가 있으면 콜드 세션을 sessionPersistence 대신 sessionData로 읽는다', async (t) => {
    const f = await fixture(t)
    const opened = []
    f.ctx.provide('sessionData', {
      open: async (id, options) => {
        opened.push({ id, mode: options.mode })
        options.signal.throwIfAborted()
        return {
          header: { version: SESSION_FORMAT_VERSION, id, cwd: '/', createdAt: 0, isSeeded: false },
          inheritedEventCount: 0,
          snapshotEvents: () => [{ type: 'turn/start', seq: 0, time: 0, data: {} }],
        }
      },
    })
    assert.equal((await f.rpc()).ok, true)
    assert.deepEqual(opened, [{ id: 'test', mode: 'read' }])
    assert.deepEqual(f.inspections, [])
    assert.deepEqual(f.activations, [])
    assert.deepEqual(f.prepared, [{ id: 'test', mode: 'restore', seq: 1 }])
  })

  await test('현재 브랜치의 PR만 표시하고, 없는 요청·실패한 조회·CLI 없음을 구분한다', async (t) => {
    const f = await fixture(t)
    assert.deepEqual(await f.rpc(), {
      ok: true,
      value: {
        provider: 'github',
        repository: 'github.com/team/project',
        branch: 'feat/sidebar',
        request: {
          number: 17,
          title: 'A <request> & title',
          url: github.url,
          author: 'alice',
          source: 'feat/sidebar',
          target: 'release',
          draft: true,
          state: 'open',
          ...details,
          changes: {
            complete: true,
            files: [{ path: 'src/example.ts' }],
            diff: 'diff --git a/src/example.ts b/src/example.ts\n+hello\n',
          },
        },
      },
    })
    f.setRows(null)
    assert.equal((await f.rpc()).value.request, null)
    f.setRows({ ...github, headRefName: 'unrelated' })
    assert.equal((await f.rpc()).value.request, null)
    f.setRows({ ...github, headRepository: { nameWithOwner: 'someone/project' } })
    assert.equal((await f.rpc()).value.request, null)
    f.setRows({ ...github, state: 'MERGED', url: 'https://github.com/upstream/project/pull/17' })
    assert.equal((await f.rpc()).value.request.state, 'merged')
    f.fail()
    assert.equal((await f.rpc()).error.code, 'command_failed')
    f.missing()
    assert.equal((await f.rpc()).error.code, 'cli_missing')
  })

  await test('변경 내용을 읽지 못하면 승인을 막고 댓글과 변경 요청은 허용한다', async (t) => {
    const f = await fixture(t)
    f.setRows({ ...github, isDraft: false })
    f.dispatch((args, next) => (args[0] === 'pr' && args[1] === 'diff' ? new Error('unavailable') : next(args)))
    const item = (await f.rpc()).value.request
    assert.equal(item.changes.complete, false)
    assert.equal(item.detailsError, undefined)
    assert.equal((await f.action({ action: 'approve' })).error.code, 'action_failed')
    for (const action of ['comment', 'request_changes']) {
      assert.deepEqual(await f.action({ action, body: 'Feedback' }), { ok: true, value: { completed: true } })
    }
  })

  await test('GitHub은 PR이 없는 브랜치와 인증·전송 오류를 구분한다', async (t) => {
    const f = await fixture(t)
    f.dispatch(() => new Error('no pull requests found for branch "feat/sidebar"\n'))
    assert.equal((await f.summary()).value.request, null)
    for (const message of ['HTTP 401: Bad credentials', 'error connecting to api.github.com']) {
      f.dispatch(() => new Error(message))
      assert.equal((await f.summary()).error.code, 'command_failed')
    }
  })

  await test('느린 세부 정보 엔드포인트가 실패해도 리뷰를 활성화하거나 신원 검사를 우회하지 않고 개요를 제공한다', async (t) => {
    const f = await fixture(t)
    f.setRows({ ...github, body: 'Overview without waiting for CI or diff' })
    f.dispatch((args, next) => (!args.includes('--repo') ? next(args) : new Error('detail unavailable')))
    const result = await f.summary()
    assert.equal(result.ok, true)
    assert.equal(result.value.request.title, github.title)
    assert.equal(result.value.request.body, 'Overview without waiting for CI or diff')
    assert.equal(result.value.request.headSha, '')
    assert.equal((await f.rpc()).value.request.detailsError, true)
    assert.equal((await f.action({ action: 'comment', body: 'Do not send' })).error.code, 'stale_request')
    f.setRows({ ...github, headRepository: { nameWithOwner: 'other/project' } })
    assert.equal((await f.summary()).value.request, null)
    assert.equal((await f.summary({ principal: { kind: 'viewer', sessionId: 'test' } })).status, 403)
  })

  await test('명시적 GitHub URL은 현재가 아닌 정확한 PR을 불러오고, 변경은 여전히 현재 브랜치를 대상으로 한다', async (t) => {
    const f = await fixture(t)
    const clicked = {
      ...github,
      number: 29,
      url: 'https://github.com/team/project/pull/29',
      headRefName: 'different-branch',
      headRepository: { nameWithOwner: 'contributor/fork' },
    }
    f.dispatch((args, next) =>
      args[1] === 'view' && args.includes('--repo') ? { ...next(args), ...clicked } : next(args)
    )
    const overview = await f.summary(owner, clicked.url)
    assert.equal(overview.value.request.number, 29)
    assert.equal(overview.value.request.body, details.body)
    assert.equal(overview.value.request.headSha, '')
    assert.equal(f.calls.length, 1)
    for (const suffix of ['', '/files', '/commits', '/checks']) {
      const before = f.calls.length
      const result = await f.lookup(`${clicked.url}${suffix}?diff=split#discussion_r1`)
      assert.equal(result.ok, true)
      assert.equal(result.value.branch, 'feat/sidebar')
      assert.equal(result.value.request.number, 29)
      assert.equal(result.value.request.url, clicked.url)
      assert.equal(result.value.request.source, 'different-branch')
      assert.equal(result.value.request.detailsError, undefined)
      const calls = f.calls.slice(before).map((call) => call.argv)
      assert.deepEqual(calls[0].slice(0, 6), ['gh', 'pr', 'view', '29', '--repo', 'https://github.com/team/project'])
      assert.ok(!calls.some((args) => args[2] === 'status'))
    }
    assert.equal((await f.rpc()).value.request.number, 17)
    const before = f.calls.length
    assert.equal(
      (await f.action({ requestUrl: clicked.url, action: 'comment', body: 'Do not mutate another PR' })).error.code,
      'stale_request'
    )
    assert.equal(f.calls[before].argv[2], 'view')
    assert.ok(!f.calls.some((call) => call.argv.includes('POST') || call.argv.includes('PUT')))
  })

  await test('명시적 URL은 관련 없는 저장소·호스트·잘못된 ID를 클릭한 대상 조회 없이 거부한다', async (t) => {
    const f = await fixture(t)
    for (const requestUrl of [
      'https://github.com/other/project/pull/29',
      'https://github.com/team/other/pull/29',
      'https://other.example/team/project/pull/29',
      'https://github.com.evil.example/team/project/pull/29',
      'http://github.com/team/project/pull/29',
      'https://github.com:8443/team/project/pull/29',
      'https://user:secret@github.com/team/project/pull/29',
      'https://@github.com/team/project/pull/29',
      'https://:@github.com/team/project/pull/29',
      'javascript:alert(1)',
      '//github.com/team/project/pull/29',
      'not a URL',
      `${github.url}/reviews`,
      'https://github.com/team/project/pull/0',
      'https://github.com/team/project/pull/-1',
      'https://github.com/team/project/pull/9007199254740992',
      'https://github.com/team/project/pull/%32%39',
      'https://github.com/team/project/other/../pull/29',
      'https://github.com/team/project/pull/29\\files',
      `${github.url}?${'x'.repeat(4096)}`,
      '',
      null,
      29,
      {},
    ]) {
      const result = await f.lookup(requestUrl)
      assert.equal(result.ok, false, JSON.stringify(requestUrl))
      assert.equal(result.error.code, 'unsupported', JSON.stringify(requestUrl))
    }
    assert.ok(f.calls.every((call) => call.argv[0] === 'gh'))
    assert.ok(f.calls.every((call) => ['view', 'diff'].includes(call.argv[2])))
    assert.ok(f.calls.every((call) => !call.argv.includes('--repo') || call.argv[3] === github.url))
    const before = f.calls.length
    const viewer = { principal: { kind: 'session', sessionId: 'test' }, interactions: 'answer' }
    assert.equal((await f.lookup(github.url, viewer)).status, 403)
    assert.equal(f.calls.length, before)
  })

  await test('명시적 GitHub 링크는 저장소 대소문자와 현재 업스트림 포크 관계를 보존한다', async (t) => {
    const mixed = await fixture(t, 'git@github.com:Team/Project.git')
    assert.equal((await mixed.lookup(github.url)).value.request.url, github.url)
    assert.equal((await mixed.lookup('https://github.com/TEAM/PROJECT/pull/17')).value.request.url, github.url)
    const fork = await fixture(t)
    const upstream = 'https://github.com/upstream/project/pull/17'
    fork.setRows({ ...github, url: upstream })
    const overview = await fork.summary(owner, upstream)
    assert.equal(overview.value.request.url, upstream)
    assert.equal(overview.value.request.headSha, '')
    assert.equal(fork.calls.length, 1)
    const result = await fork.lookup(`${upstream}/files#discussion`)
    assert.equal(result.ok, true)
    assert.equal(result.value.request.url, upstream)
    assert.equal(fork.calls[0].argv[2], 'view')
    const mismatch = await fork.lookup('https://github.com/upstream/project/pull/18')
    assert.equal(mismatch.error.code, 'unsupported')
    assert.ok(!fork.calls.some((call) => call.argv.includes('18')))
  })

  await test('명시적 GitHub 조회는 다른 요청에 대한 CLI 응답을 폴백 없이 거부한다', async (t) => {
    const f = await fixture(t)
    assert.equal((await f.lookup('https://github.com/team/project/pull/29')).error.code, 'invalid_response')
    assert.equal(f.calls.length, 1)
    f.setRows(null)
    assert.equal((await f.lookup(github.url)).error.code, 'invalid_response')
  })

  await test('명시적 GitLab URL은 신뢰된 중첩 프로젝트에서 현재가 아닌 정확한 MR을 불러온다', async (t) => {
    const f = await fixture(t, 'git@gitlab.com:team/sub/project.git')
    const requestUrl = 'https://gitlab.com/team/sub/project/-/merge_requests/29'
    f.setRows([
      {
        iid: 29,
        title: 'A different MR',
        web_url: requestUrl,
        source_branch: 'other-branch',
        target_branch: 'main',
        state: 'opened',
        source_project_id: 42,
        target_project_id: 41,
      },
    ])
    const result = await f.lookup(`${requestUrl}?view=inline#note_1`)
    assert.equal(result.ok, true)
    assert.equal(result.value.request.number, 29)
    assert.equal(result.value.request.source, 'other-branch')
    assert.equal(result.value.request.detailsError, undefined)
    assert.deepEqual(f.calls[0].argv.slice(0, 6), [
      'glab',
      'mr',
      'view',
      '29',
      '--repo',
      'https://gitlab.com/team/sub/project',
    ])
    assert.ok(!f.calls.some((call) => call.argv[2] === 'list'))
    const before = f.calls.length
    assert.equal((await f.lookup('https://gitlab.com/team/other/-/merge_requests/29')).error.code, 'unsupported')
    assert.equal(f.calls.length, before)
    assert.equal((await f.action({ requestUrl, action: 'comment', body: 'Not current' })).error.code, 'stale_request')
    assert.ok(!f.calls.some((call) => call.argv[2] === 'note'))
  })

  await test('추적 중인 GitLab 리모트를 사용하고, 중첩 그룹을 보존하며, MR 초안 필드를 정규화한다', async (t) => {
    const f = await fixture(t)
    f.git('remote', 'add', 'upstream', 'ssh://git@gitlab.com:2222/team/sub/project.git')
    f.git('config', 'branch.feat/sidebar.remote', 'upstream')
    f.git('config', 'branch.feat/sidebar.merge', 'refs/heads/topic')
    f.setRows([
      {
        iid: 8,
        title: 'GitLab request',
        web_url: 'https://gitlab.com/team/sub/project/-/merge_requests/8',
        author: { username: 'bob' },
        source_branch: 'topic',
        target_branch: 'main',
        work_in_progress: true,
        state: 'opened',
        source_project_id: 41,
        target_project_id: 41,
      },
    ])
    const result = await f.rpc()
    assert.equal(result.ok, true)
    assert.equal(result.value.provider, 'gitlab')
    assert.equal(result.value.repository, 'gitlab.com/team/sub/project')
    assert.deepEqual(result.value.request, {
      number: 8,
      title: 'GitLab request',
      url: 'https://gitlab.com/team/sub/project/-/merge_requests/8',
      author: 'bob',
      source: 'topic',
      target: 'main',
      draft: true,
      state: 'open',
      body: 'GitLab body',
      headSha: sha,
      comments: [
        { author: 'bob', body: 'MR comment', url: 'https://gitlab.com/team/sub/project/-/merge_requests/8#note_5' },
      ],
      reviews: [{ author: 'carol', body: '', state: 'APPROVED' }],
      changes: {
        complete: true,
        files: [{ path: 'src/example.ts' }],
        diff: 'diff --git a/src/example.ts b/src/example.ts\n@@ -1 +1 @@\n+hello',
      },
    })
    f.setRows([])
    assert.equal((await f.rpc()).value.request, null)
    f.setRows([
      {
        iid: 9,
        title: 'Another fork',
        web_url: 'https://gitlab.com/team/sub/project/-/merge_requests/9',
        source_branch: 'topic',
        target_branch: 'main',
        state: 'opened',
        source_project_id: 42,
        target_project_id: 41,
      },
    ])
    assert.equal((await f.rpc()).value.request, null)
  })

  await test('잘못된 CLI 데이터와 안전하지 않은 링크를 노출하지 않고 거부한다', async (t) => {
    const f = await fixture(t)
    for (const rows of [
      { items: [] },
      [github],
      { ...github, number: -1 },
      { ...github, url: 'javascript:alert(1)' },
      { ...github, url: 'https://other.example/team/project/pull/17' },
    ]) {
      f.setRows(rows)
      assert.equal((await f.rpc()).error.code, 'invalid_response')
    }
  })

  await test('공유 뷰어와 알 수 없는 세션을 거부하고, 없는 리모트를 보고한다', async (t) => {
    const f = await fixture(t)
    const viewer = { principal: { kind: 'session', sessionId: 'test' }, interactions: 'answer' }
    assert.equal((await f.rpc(viewer)).status, 403)
    assert.equal((await f.rpc(owner, 'unknown')).error.code, 'unavailable')
    f.git('remote', 'remove', 'origin')
    assert.equal((await f.rpc()).error.code, 'repository')
  })

  await test('엔터프라이즈 호스트에는 명시적 provider 설정을 요구하고 리모트 userinfo는 절대 전달하지 않는다', async (t) => {
    const remote = 'https://user:private@git.example.com/team/project.git'
    const auto = await fixture(t, remote)
    assert.equal((await auto.rpc()).error.code, 'unsupported')
    const enterprise = await fixture(t, remote, 'github')
    enterprise.setRows({ ...github, url: 'https://git.example.com/team/project/pull/17' })
    assert.equal((await enterprise.rpc()).value.repository, 'git.example.com/team/project')
  })

  await test('GitHub 작업은 완료 여부만 반환하고, 리뷰를 최신 SHA에 고정하며, 실패를 절대 재시도하지 않는다', async (t) => {
    const f = await fixture(t)
    f.setRows({ ...github, isDraft: false })
    for (const action of [
      { action: 'comment', body: '--admin\n$(touch /tmp/nope)' },
      { action: 'approve', body: 'Looks good' },
      { action: 'request_changes', body: 'Please fix' },
    ]) {
      const before = f.calls.length
      assert.deepEqual(await f.action(action), { ok: true, value: { completed: true } })
      const calls = f.calls.slice(before).map((call) => call.argv)
      assert.equal(calls[0][2], 'view')
      assert.equal(calls[1][2], 'view')
      const mutation = calls.at(-1)
      assert.ok(mutation.includes('repos/team/project/pulls/17/reviews'))
      assert.ok(mutation.includes(`commit_id=${sha}`))
      assert.ok(
        mutation.includes(
          `event=${action.action === 'approve' ? 'APPROVE' : action.action === 'comment' ? 'COMMENT' : 'REQUEST_CHANGES'}`
        )
      )
      assert.ok(mutation.includes(`body=${action.body}`))
      assert.equal(mutation[mutation.indexOf('--hostname') + 1], 'github.com')
      for (const flag of ['--admin', '--auto', '--delete-branch', '--commit-id']) assert.ok(!mutation.includes(flag))
    }
    f.dispatch((args, next) => (args.includes('POST') ? new Error('denied') : next(args)))
    assert.equal((await f.action({ action: 'comment', body: 'Denied' })).error.code, 'action_failed')
    assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, 4)
    assert.ok(!f.calls.some((call) => call.argv.includes('PUT') || call.argv.some((arg) => arg.endsWith('/merge'))))
  })

  await test('오래된 SHA, URL, 변경된 소스, 없는 요청, 닫힌 요청은 변경 없이 거부한다', async (t) => {
    const f = await fixture(t)
    const mutations = () =>
      f.calls.filter(
        (call) => ['merge', 'comment', 'note', 'approve'].includes(call.argv[2]) || call.argv.includes('POST')
      )
    assert.equal((await f.action({ headSha: 'b'.repeat(40) })).error.code, 'stale_request')
    assert.equal((await f.action({ requestUrl: 'https://github.com/team/other/pull/17' })).error.code, 'stale_request')
    f.dispatch((args, next) => (args[1] === 'view' ? { ...next(args), headRefOid: 'b'.repeat(40) } : next(args)))
    assert.equal((await f.action()).error.code, 'stale_request')
    f.dispatch(undefined)
    f.setRows({ ...github, headRefName: 'other' })
    assert.equal((await f.action()).error.code, 'stale_request')
    f.setRows(null)
    assert.equal((await f.action()).error.code, 'stale_request')
    f.setRows({ ...github, state: 'CLOSED' })
    assert.equal((await f.action()).error.code, 'action_failed')
    assert.equal(mutations().length, 0)
  })

  await test('CLI를 호출하기 전에 작업 허용 목록, 길이, URL, 전략, 소유자 접근 권한을 검증한다', async (t) => {
    const f = await fixture(t)
    for (const input of [
      { action: 'delete' },
      { action: 'merge', strategy: '--admin' },
      { strategy: 'merge' },
      { action: 'comment' },
      { action: 'request_changes', body: '  ' },
      { body: 'x'.repeat(60_001) },
      { body: 'x\0y' },
      { extra: true },
      { headSha: '--help' },
      { requestUrl: 'javascript:alert(1)' },
      { requestUrl: 'https://user:pass@github.com/team/project/pull/17' },
      { sessionId: 'x'.repeat(257) },
      { action: 'merge', body: 'message' },
    ])
      assert.equal((await f.action(input)).error.code, 'invalid_payload')
    const viewer = { principal: { kind: 'session', sessionId: 'test' }, interactions: 'answer' }
    assert.equal((await f.action({}, viewer)).status, 403)
    assert.equal((await f.action({ sessionId: 'unknown' })).error.code, 'unavailable')
    assert.equal(f.calls.length, 0)
  })

  await test('세부 정보 실패와 안전하지 않은 댓글 링크는 명시적으로 드러나 작업을 막는다', async (t) => {
    const f = await fixture(t)
    for (const dispatch of [
      (args, next) =>
        args[1] === 'view' && args.includes('--repo')
          ? { ...next(args), comments: [{ author: { login: 'bob' }, body: 'bad', url: 'file:///tmp/x' }] }
          : next(args),
      (args, next) =>
        args[1] === 'view' && args.includes('--repo')
          ? { ...next(args), reviews: [{ author: { login: 'carol' }, body: null, state: 'COMMENTED' }] }
          : next(args),
    ]) {
      f.dispatch(dispatch)
      const item = (await f.rpc()).value.request
      assert.equal(item.detailsError, true)
      assert.equal(item.body, details.body)
      assert.equal((await f.action()).error.code, 'action_failed')
    }
    assert.ok(!f.calls.some((call) => call.argv.includes('POST')))
  })

  await test('GitLab 세부 정보와 변경은 명시적 중첩 저장소와 SHA를 사용하고, 지원하지 않는 작업은 절대 쓰지 않는다', async (t) => {
    const f = await fixture(t, 'git@gitlab.com:team/sub/project.git')
    const requestUrl = 'https://gitlab.com/team/sub/project/-/merge_requests/8'
    f.setRows([
      {
        iid: 8,
        title: 'MR',
        web_url: requestUrl,
        author: { username: 'alice' },
        source_branch: 'feat/sidebar',
        target_branch: 'main',
        state: 'opened',
        source_project_id: 41,
        target_project_id: 41,
      },
    ])
    assert.equal((await f.rpc()).value.request.comments[0].body, 'MR comment')
    for (const input of [{ action: 'comment', body: '--help; echo unsafe' }, { action: 'approve' }]) {
      assert.deepEqual(await f.action({ ...input, requestUrl }), { ok: true, value: { completed: true } })
      const args = f.calls.at(-1).argv
      assert.equal(args[args.indexOf('--repo') + 1], 'https://gitlab.com/team/sub/project')
      assert.ok(args.includes('8'))
      if (input.action === 'comment') assert.equal(args[args.indexOf('--message') + 1], input.body)
      else assert.equal(args[args.indexOf('--sha') + 1], sha)
    }
    const writes = () => f.calls.filter((call) => ['approve', 'merge', 'note'].includes(call.argv[2])).length
    const count = writes()
    assert.equal(
      (await f.action({ requestUrl, action: 'request_changes', body: 'Fix' })).error.code,
      'unsupported_action'
    )
    assert.equal((await f.action({ requestUrl, body: 'Review text' })).error.code, 'unsupported_action')
    assert.equal((await f.action({ requestUrl, headSha: 'b'.repeat(40) })).error.code, 'stale_request')
    assert.equal((await f.action({ requestUrl, action: 'merge' })).error.code, 'invalid_payload')
    assert.equal((await f.action({ requestUrl, ...mergeInput, target: 'main' })).error.code, 'action_failed')
    assert.equal(writes(), count)
    for (const call of f.calls.filter((call) => call.argv[1] === 'api')) {
      assert.equal(call.argv[call.argv.indexOf('--hostname') + 1], 'gitlab.com')
      assert.ok(call.argv.some((arg) => arg.startsWith('projects/team%2Fsub%2Fproject/')))
    }
    f.dispatch((args, next) => (args[1] === 'approve' ? new Error('denied') : next(args)))
    assert.equal((await f.action({ requestUrl })).error.code, 'action_failed')
    for (const failed of ['/notes?', '/approvals']) {
      f.dispatch((args, next) => (args.some((arg) => arg.includes(failed)) ? new Error('read denied') : next(args)))
      const partial = (await f.rpc()).value.request
      assert.equal(partial.detailsError, true)
      assert.equal(partial.body, 'GitLab body')
      if (failed !== '/approvals') assert.equal(partial.reviews[0].author, 'carol')
      if (failed !== '/notes?') assert.equal(partial.comments[0].body, 'MR comment')
      assert.equal((await f.action({ requestUrl })).error.code, 'action_failed')
    }
  })

  await test('엔터프라이즈 GitHub 리뷰 API는 명시적 업스트림 호스트 이름을 사용하고 리모트 자격 증명은 절대 사용하지 않는다', async (t) => {
    const f = await fixture(t, 'https://user:secret@git.example.com/team/project.git', 'github')
    const requestUrl = 'https://git.example.com/upstream/project/pull/17'
    f.setRows({ ...github, url: requestUrl, isDraft: false })
    assert.deepEqual(await f.action({ requestUrl }), { ok: true, value: { completed: true } })
    const args = f.calls.at(-1).argv
    assert.ok(args.includes('repos/upstream/project/pulls/17/reviews'))
    assert.equal(args[args.indexOf('--hostname') + 1], 'git.example.com')
    assert.ok(!f.calls.some((call) => call.argv.some((arg) => arg.includes('user:secret'))))
  })

  await test('GitHub 또는 GitLab의 head가 이동하면 세부 정보 스냅샷을 불완전으로 표시하고 변경을 막는다', async (t) => {
    for (const provider of ['github', 'gitlab']) {
      const f = await fixture(
        t,
        provider === 'github' ? 'git@github.com:team/project.git' : 'git@gitlab.com:team/project.git'
      )
      const requestUrl = provider === 'github' ? github.url : 'https://gitlab.com/team/project/-/merge_requests/8'
      if (provider === 'gitlab')
        f.setRows([
          {
            iid: 8,
            title: 'MR',
            web_url: requestUrl,
            source_branch: 'feat/sidebar',
            target_branch: 'main',
            state: 'opened',
            source_project_id: 41,
            target_project_id: 41,
          },
        ])
      let views = 0
      f.dispatch((args, next) => {
        if (args[1] !== 'view' || args.includes('changedFiles,files')) return next(args)
        views++
        return { ...next(args), ...(views % 2 === 0 ? { headRefOid: 'b'.repeat(40), sha: 'b'.repeat(40) } : {}) }
      })
      assert.equal((await f.rpc()).value.request.detailsError, true)
      assert.equal((await f.action({ requestUrl, action: 'comment', body: 'Review' })).error.code, 'action_failed')
      assert.ok(!f.calls.some((call) => call.argv.includes('POST') || call.argv[2] === 'note'))
    }
  })

  await test('초안 PR의 승인은 거부하지만 댓글은 허용한다', async (t) => {
    const f = await fixture(t)
    f.setRows({ ...github, isDraft: true })
    assert.equal((await f.action({ action: 'approve' })).error.code, 'action_failed')
    assert.ok(!f.calls.some((call) => call.argv.includes('POST')))
    assert.deepEqual(await f.action({ action: 'comment', body: 'Early feedback' }), {
      ok: true,
      value: { completed: true },
    })
    assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, 1)
  })

  await test('모든 CLI 명령을 격리하고 동시 세션 작업을 재시도 없이 거부한다', async (t) => {
    const f = await fixture(t)
    f.confine()
    const input = { action: 'comment', body: '@private-file; $(echo no)' }
    const results = await Promise.all([f.action(input), f.action(input)])
    assert.equal(results.filter((result) => result.ok).length, 1)
    assert.equal(results.find((result) => !result.ok).error.code, 'action_failed')
    assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, 1)
    assert.ok(f.confined.some((argv) => argv.includes('symbolic-ref')))
    for (const call of f.calls) {
      assert.ok(f.confined.some((argv) => JSON.stringify(argv) === JSON.stringify(call.argv)))
      for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GH_REPO', 'GH_HOST', 'GITLAB_REPO', 'GITLAB_HOST'])
        assert.equal(call.env[key], undefined)
    }
    assert.equal((await f.action(input)).ok, true)
    assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, 2)
  })

  await test('GitLab 세부 정보 페이지네이션은 이후 댓글을 불러오고 형식이 잘못된 페이지에서는 명시적으로 실패한다', async (t) => {
    const f = await fixture(t, 'git@gitlab.com:team/project.git')
    const requestUrl = 'https://gitlab.com/team/project/-/merge_requests/8'
    f.setRows([
      {
        iid: 8,
        title: 'MR',
        web_url: requestUrl,
        source_branch: 'feat/sidebar',
        target_branch: 'main',
        state: 'opened',
        source_project_id: 41,
        target_project_id: 41,
      },
    ])
    f.dispatch((args, next) => {
      const endpoint = args.find((arg) => arg.includes('/notes?'))
      if (!endpoint) return next(args)
      if (endpoint.includes('page=2'))
        return [{ id: 101, author: { username: 'last' }, body: 'last comment', system: false }]
      return Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        author: { username: 'first' },
        body: 'comment',
        system: false,
      }))
    })
    const item = (await f.rpc()).value.request
    assert.equal(item.detailsError, undefined)
    assert.equal(item.comments.length, 101)
    assert.equal(item.comments.at(-1).body, 'last comment')
    f.dispatch((args, next) => (args.some((arg) => arg.includes('/notes?')) ? { error: 'not an array' } : next(args)))
    assert.equal((await f.rpc()).value.request.detailsError, true)
  })

  const forge = {
    number: 23,
    title: 'Review a feature',
    html_url: 'https://forge.example:3443/git/team/project/pulls/23',
    user: { login: 'alice' },
    head: { ref: 'feat/sidebar', sha, repo: { full_name: 'team/project' } },
    base: { ref: 'release', repo: { full_name: 'team/project' } },
    draft: false,
    merged: false,
    mergeable: true,
    state: 'open',
    body: '## Summary\nA forge request',
    changed_files: 1,
  }

  await test('명시적 forge URL은 브랜치 탐색이 아니라 신뢰된 로그인 포트와 접두사를 사용해 정확한 PR을 읽는다', async (t) => {
    for (const remote of [
      'https://forge.example:3443/git/team/project.git',
      'ssh://git@forge.example:2222/team/project.git',
    ]) {
      const f = await fixture(t, remote, 'forgejo')
      const clicked = {
        ...forge,
        number: 29,
        html_url: 'https://forge.example:3443/git/team/project/pulls/29',
        head: { ...forge.head, ref: 'different-branch', repo: { full_name: 'contributor/fork' } },
      }
      f.setRows(clicked)
      const result = await f.lookup(`${clicked.html_url}?view=split#issuecomment-1`)
      assert.equal(result.ok, true)
      assert.equal(result.value.request.number, 29)
      assert.equal(result.value.request.source, 'different-branch')
      assert.equal(result.value.request.detailsError, undefined)
      const api = f.calls.filter((call) => call.argv[1] === 'api')
      assert.equal(api[0].argv.at(-1), 'https://forge.example:3443/git/api/v1/repos/team/project/pulls/29')
      assert.ok(api.every((call) => call.argv[call.argv.indexOf('--login') + 1] === 'work'))
      assert.ok(!api.some((call) => call.argv.at(-1).includes('/pulls?')))
      const before = api.length
      assert.equal(
        (await f.lookup('https://forge.example:3443/git/unrelated/project/pulls/29')).error.code,
        'unsupported'
      )
      assert.ok(
        f.calls
          .filter((call) => call.argv[1] === 'api')
          .slice(before)
          .every((call) => call.argv.at(-1).startsWith('https://forge.example:3443/git/api/v1/repos/team/project'))
      )
      assert.equal(
        (await f.action({ requestUrl: clicked.html_url, action: 'comment', body: 'Not current' })).error.code,
        'stale_request'
      )
      assert.ok(!f.calls.some((call) => call.argv.includes('POST')))
    }
  })

  await test('Forge는 선택적 변경 파일 수 대신 페이지 총계를 검증하고 상한에서 중단한다', async (t) => {
    const f = await fixture(t, 'https://forge.example:3443/git/team/project.git', 'forgejo')
    const withoutCount = { ...forge }
    delete withoutCount.changed_files
    f.setRows(withoutCount)
    assert.equal((await f.rpc()).value.request.changes.complete, true)
    f.fileCount(2)
    assert.equal((await f.rpc()).value.request.changes.complete, false)
    f.fileCount(null)
    assert.equal((await f.rpc()).value.request.changes.complete, false)
    f.fileCount(150)
    const before = f.calls.length
    const request = (await f.rpc()).value.request
    assert.equal(request.changes.complete, false)
    assert.equal(request.comments[0].body, 'Comment')
    assert.ok(f.calls.slice(before).filter((call) => call.argv.some((arg) => arg.includes('/files?'))).length <= 3)
  })

  await test('Gitea와 Forgejo는 같은 사이드바 세부 정보를 불러오고 댓글과 SHA에 고정한 리뷰를 지원한다', async (t) => {
    for (const provider of ['gitea', 'forgejo']) {
      const f = await fixture(t, 'https://forge.example:3443/git/team/project.git', provider)
      f.setRows(forge)
      const result = await f.rpc()
      assert.equal(result.ok, true)
      assert.equal(result.value.provider, provider)
      const item = result.value.request
      assert.equal(item.detailsError, undefined)
      assert.equal(item.url, forge.html_url)
      assert.equal(item.headSha, sha)
      assert.equal(item.body, forge.body)
      assert.equal(item.comments[0].body, 'Comment')
      assert.equal(item.reviews[0].author, 'carol')
      f.confine()
      for (const input of [
        { action: 'comment', body: '@private-file; $(echo unsafe)\ntrue' },
        { action: 'approve', body: 'Reviewed' },
        { action: 'request_changes', body: 'Please fix this' },
      ]) {
        assert.deepEqual(await f.action({ requestUrl: forge.html_url, ...input }), {
          ok: true,
          value: { completed: true },
        })
        const args = f.calls.at(-1).argv
        assert.equal(args[args.indexOf('--login') + 1], 'work')
        assert.ok(args.includes('POST'))
        assert.ok(args.includes(`body=${input.body}`))
        if (input.action !== 'comment') {
          assert.ok(args.includes(`commit_id=${sha}`))
          assert.ok(args.includes(`event=${input.action === 'approve' ? 'APPROVED' : 'REQUEST_CHANGES'}`))
        }
      }
      const writesBeforeMerge = f.calls.filter((call) => call.argv.includes('POST')).length
      assert.equal(
        (await f.action({ requestUrl: forge.html_url, ...mergeInput, target: 'release' })).error.code,
        'action_failed'
      )
      assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, writesBeforeMerge)
      for (const call of f.calls.filter((call) => call.argv[1] === 'api')) {
        assert.match(call.argv.at(-1), /^https:\/\/forge\.example:3443\/git\/api\/v1\/repos\/team\/project(?:\/|$)/)
        assert.ok(!/\/(?:merge|statuses|branches)\b/.test(call.argv.at(-1)))
        for (const key of ['GITEA_INSTANCE_URL', 'GITEA_TOKEN', 'GH_TOKEN', 'TEA_LOGIN'])
          assert.equal(call.env[key], undefined)
      }
      assert.ok(f.confined.some((argv) => argv[0] === 'tea'))
    }
  })

  await test('forge 조회는 설정된 정확한 인스턴스를 선택하고, SSH 웹 포트와 접두사를 보존하며, HTTP 오류에서 실패한다', async (t) => {
    const f = await fixture(t, 'ssh://git@forge.example:2222/team/project.git', 'forgejo')
    f.setRows(forge)
    assert.equal((await f.rpc()).value.request.url, forge.html_url)
    f.dispatch((args, next) =>
      args[0] === 'login' ? [{ name: 'wrong', url: 'https://other.invalid', ssh_host: 'other.invalid' }] : next(args)
    )
    const reads = f.calls.length
    assert.equal((await f.rpc()).ok, false)
    assert.equal(f.calls.length, reads + 1) // Only public login metadata was inspected.
    f.dispatch((args, next) =>
      args[0] === 'login' ? [...next(args), { ...next(args)[1], name: 'ambiguous' }] : next(args)
    )
    assert.equal((await f.rpc()).ok, false)
    f.dispatch(undefined)
    f.httpStatus(403)
    assert.equal((await f.rpc()).error.code, 'command_failed') // tea itself still exits zero.
    assert.ok(!f.calls.some((call) => call.argv.includes('POST')))
    f.httpStatus(200)
    f.dispatch((args, next) => {
      if (args.includes('POST')) f.httpStatus(409)
      return next(args)
    })
    assert.equal(
      (await f.action({ requestUrl: forge.html_url, action: 'comment', body: 'Conflict' })).error.code,
      'action_failed'
    )
    assert.equal(f.calls.filter((call) => call.argv.includes('POST')).length, 1)
    const publicForge = await fixture(t, 'git@codeberg.org:team/project.git', 'auto', 'https://codeberg.org')
    publicForge.setRows({ ...forge, html_url: 'https://codeberg.org/team/project/pulls/23' })
    const publicView = (await publicForge.rpc()).value
    assert.equal(publicView.provider, 'forgejo')
    assert.equal(publicView.request.detailsError, undefined)
  })

  await test('forge 리뷰는 오래된 head, 초안 승인, 실패한 세부 정보를 우회 없이 막는다', async (t) => {
    const f = await fixture(t, 'https://forge.example:3443/git/team/project.git', 'gitea')
    f.setRows(forge)
    const mutations = () => f.calls.filter((call) => call.argv.includes('POST')).length
    assert.equal((await f.action({ requestUrl: forge.html_url, headSha: 'b'.repeat(40) })).error.code, 'stale_request')
    f.dispatch((args, next) => (args.some((arg) => arg.includes('/reviews?')) ? new Error('read denied') : next(args)))
    assert.equal((await f.rpc()).value.request.detailsError, true)
    assert.equal((await f.action({ requestUrl: forge.html_url })).error.code, 'action_failed')
    f.dispatch(undefined)
    f.setRows({ ...forge, draft: true })
    assert.equal((await f.action({ requestUrl: forge.html_url })).error.code, 'action_failed')
    assert.equal(mutations(), 0)
    f.setRows({ ...forge, head: { ...forge.head, repo: { full_name: 'someone/project' } } })
    assert.equal((await f.rpc()).value.request, null)
    f.setRows(forge)
    assert.equal((await f.action({ requestUrl: forge.html_url })).ok, true)
    assert.equal(mutations(), 1)
  })

  await test('forge 페이지네이션은 이후 리뷰 페이지를 포함하고, 포크 부모에서 PR을 찾는다', async (t) => {
    const f = await fixture(t, 'https://forge.example:3443/git/team/project.git', 'forgejo')
    const parentRequest = {
      ...forge,
      html_url: 'https://forge.example:3443/git/upstream/project/pulls/23',
      base: { ...forge.base, repo: { full_name: 'upstream/project' } },
    }
    f.setRows(parentRequest)
    f.dispatch((args, next) => {
      const endpoint = args.at(-1)
      if (endpoint.endsWith('/repos/team/project')) return { ...next(args), parent: { full_name: 'upstream/project' } }
      if (endpoint.includes('/repos/team/project/pulls?')) return []
      if (endpoint.includes('/reviews?')) {
        const page = new URL(endpoint).searchParams.get('page')
        return page === '1'
          ? [{ id: 2, user: { login: 'carol' }, body: 'Older rejection', state: 'REQUEST_CHANGES' }]
          : page === '2'
            ? [{ id: 3, user: { login: 'carol' }, body: 'Approved', state: 'APPROVED' }]
            : []
      }
      return next(args)
    })
    const result = (await f.rpc()).value.request
    assert.equal(result.detailsError, undefined)
    assert.equal(result.url, parentRequest.html_url)
    assert.deepEqual(
      result.reviews.map((review) => review.body),
      ['Older rejection', 'Approved']
    )
    const linked = await f.lookup(parentRequest.html_url)
    assert.equal(linked.ok, true)
    assert.equal(linked.value.request.url, parentRequest.html_url)
    assert.equal(linked.value.request.detailsError, undefined)
    assert.deepEqual(
      await f.action({ requestUrl: parentRequest.html_url, action: 'comment', body: 'Upstream comment' }),
      { ok: true, value: { completed: true } }
    )
    assert.ok(f.calls.at(-1).argv.at(-1).includes('/api/v1/repos/upstream/project/issues/23/comments'))
  })

  await test('자체 관리 GitLab은 읽기와 쓰기에 설정된 provider, HTTPS 포트, 중첩 네임스페이스를 사용한다', async (t) => {
    const f = await fixture(t, 'https://user:secret@gitlab.example:8443/team/sub/project.git', 'gitlab')
    const requestUrl = 'https://gitlab.example:8443/team/sub/project/-/merge_requests/8'
    f.setRows([
      {
        iid: 8,
        title: 'Self-managed MR',
        web_url: requestUrl,
        author: { username: 'alice' },
        source_branch: 'feat/sidebar',
        target_branch: 'release',
        state: 'opened',
        source_project_id: 41,
        target_project_id: 41,
      },
    ])
    assert.equal((await f.rpc()).value.request.detailsError, undefined)
    assert.equal((await f.action({ requestUrl, action: 'comment', body: 'Review' })).ok, true)
    for (const { argv } of f.calls) {
      if (argv.includes('--hostname')) assert.equal(argv[argv.indexOf('--hostname') + 1], 'gitlab.example:8443')
      if (argv.includes('--repo'))
        assert.equal(argv[argv.indexOf('--repo') + 1], 'https://gitlab.example:8443/team/sub/project')
      assert.ok(!argv.some((arg) => arg.includes('user:secret')))
    }
  })
})

await test('변경 읽기가 하위 기한을 초과해도 개요와 댓글은 보존하고 승인을 막는다', async (t) => {
  const f = await fixture(t)
  f.stallChanges()
  // The changes sub-deadline is a fixed 5s in src; shrink only that value so
  // the same abort path runs without waiting out two full deadlines. This test
  // stays outside the concurrent suite so the mock never leaks into it.
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal, 'timeout', (ms) => timeout(ms === 5_000 ? 50 : ms))
  const result = await f.rpc()
  assert.equal(result.ok, true)
  assert.equal(result.value.request.body, details.body)
  assert.equal(result.value.request.comments[0].body, 'Comment')
  assert.equal(result.value.request.changes.complete, false)
  assert.equal(result.value.request.detailsError, undefined)
  assert.equal((await f.action()).error.code, 'action_failed')
})
