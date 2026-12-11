import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { messageInput, normalizeMessage } from '../src/message.ts'
import { canCreatePr, localKey, nextIndex, requestForCheckout } from '../src/model.ts'
import { channel, mergeMethods, methods } from '../src/protocol.ts'

const checkoutOf = (state, branch) =>
  state === 'ready' ? { state, checkout: { root: '/repo', branch, commit: 'a'.repeat(40) } } : { state }

const requestArb = fc.record({
  url: fc.string(),
  snapshot: fc.oneof(
    fc.constant(undefined),
    fc.record({ headBranch: fc.string(), state: fc.constantFrom('open', 'closed', 'merged') })
  ),
})

const panelArb = fc
  .record({
    checkoutState: fc.constantFrom('ready', 'loading', 'pending'),
    branch: fc.oneof(fc.constant(null), fc.constant(''), fc.string()),
    repository: fc.oneof(fc.constant(null), fc.constant({ id: 'repository' })),
    base: fc.oneof(fc.constant(undefined), fc.string()),
    files: fc.oneof(
      fc.constant(undefined),
      fc.array(
        fc.record({
          path: fc.string(),
          additions: fc.nat(),
          deletions: fc.nat(),
        }),
        { maxLength: 4 }
      )
    ),
    changeRequests: fc.array(requestArb, { maxLength: 4 }),
    directory: fc.string(),
  })
  .map(({ checkoutState, branch, base, files, ...rest }) => ({
    ...rest,
    checkout: checkoutOf(checkoutState, branch),
    ...(base === undefined ? {} : { local: { base, files } }),
  }))

await test('PR 생성과 현재 PR 선택은 서로 배타적이고 오직 현재 브랜치의 열린 PR을 고른다', () => {
  fc.assert(
    fc.property(panelArb, (panel) => {
      const request = requestForCheckout(panel)
      if (panel.checkout.state !== 'ready' || !panel.checkout.checkout.branch) {
        assert.equal(request, undefined)
        assert.equal(canCreatePr(panel), false)
        return
      }
      if (request !== undefined) {
        assert.equal(request.snapshot.headBranch, panel.checkout.checkout.branch)
        assert.equal(request.snapshot.state, 'open')
        assert.equal(canCreatePr(panel), false)
      }
      if (canCreatePr(panel)) {
        assert.equal(request, undefined)
        assert.ok(panel.repository)
        assert.ok(panel.local?.base)
      }
    }),
    { numRuns: 200 }
  )
})

await test('조회 키는 체크아웃이 준비되기 전에는 없고 같은 사실에는 항상 같다', () => {
  fc.assert(
    fc.property(panelArb, (panel) => {
      const key = localKey(panel)
      if (panel.checkout.state !== 'ready') {
        assert.equal(key, null)
        return
      }
      assert.equal(typeof key, 'string')
      assert.equal(localKey(structuredClone(panel)), key)
    }),
    { numRuns: 200 }
  )
})

await test(
  '조회 키가 같으면 같은 파일 사실이어야 한다',
  { todo: '반례: 경로 구분자와 파일 구분자가 겹치면 다른 파일 목록이 같은 키를 만든다' },
  () => {
    const panel = (files) => ({
      directory: '/repo',
      checkout: { state: 'ready', checkout: { root: '/repo', branch: 'topic', commit: 'a'.repeat(40) } },
      local: { files },
    })
    assert.notEqual(
      localKey(panel([{ path: 'a:1:2|b', additions: 3, deletions: 4 }])),
      localKey(
        panel([
          { path: 'a', additions: 1, deletions: 2 },
          { path: 'b', additions: 3, deletions: 4 },
        ])
      )
    )
  }
)

await test('도구 모음 키 이동은 범위를 지키고 화살표는 서로를 되돌리며 Home과 End는 양끝이다', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 50 }), fc.integer({ min: 0, max: 49 }), (count, raw) => {
      const current = raw % count
      for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
        const next = nextIndex(key, current, count)
        assert.ok(next >= 0 && next < count)
      }
      assert.equal(nextIndex('ArrowLeft', nextIndex('ArrowRight', current, count), count), current)
      assert.equal(nextIndex('Home', current, count), 0)
      assert.equal(nextIndex('End', current, count), count - 1)
      assert.equal(nextIndex('Enter', current, count), null)
      let cycled = current
      for (let step = 0; step < count; step += 1) cycled = nextIndex('ArrowRight', cycled, count)
      assert.equal(cycled, current)
    }),
    { numRuns: 200 }
  )
})

await test('커밋 메시지 정규화는 유효한 결과에서만 제목과 본문의 모양을 지킨다', () => {
  fc.assert(
    fc.property(fc.string(), (raw) => {
      const message = normalizeMessage(raw)
      if (message === undefined) return
      assert.equal(message, message.trim())
      assert.ok(!message.includes('\n\n\n'))
      const [subject, ...rest] = message.split('\n')
      assert.ok(subject.length > 0 && subject.length <= 100)
      assert.ok([subject, ...rest].every((line) => line === line.trimEnd()))
      if (rest.length > 0) {
        assert.ok(message.startsWith(`${subject}\n\n`))
        const body = message.slice(subject.length + 2)
        assert.equal(body, body.trim())
        assert.ok(body.length > 0)
      }
    }),
    { numRuns: 500 }
  )
})

await test(
  '커밋 메시지 정규화는 한 번 더 적용해도 결과가 같아야 한다',
  { todo: '반례: 따옴표를 제거한 뒤 드러난 레이블을 두 번째 적용에서 제거한다' },
  () => {
    assert.equal(normalizeMessage('"Message: x"'), normalizeMessage(normalizeMessage('"Message: x"')))
  }
)

await test('모델 입력은 짧은 diff를 그대로 싣고 긴 diff는 줄 경계에서 상한 이내로 자른다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), fc.string(), fc.string(), (status, stat, diff, recent) => {
      const input = messageInput({ status, stat, diff, recent })
      const head = `Recent commit subjects:\n${recent.trim() || '(none)'}\n\nStaged status:\n${status.trim()}\n\nStaged diffstat:\n${stat.trim()}\n\nStaged diff`
      const truncated = input.startsWith(`${head} (truncated):\n`)
      assert.ok(truncated || input.startsWith(`${head}:\n`))
      const cut = input.slice((truncated ? `${head} (truncated):\n` : `${head}:\n`).length)
      assert.equal(truncated, diff.length > 24_000)
      assert.ok(diff.startsWith(cut))
      if (truncated) {
        assert.ok(cut.length <= 24_000)
        assert.ok(cut === '' || cut.endsWith('\n'))
      } else {
        assert.equal(cut, diff)
      }
    }),
    { numRuns: 300 }
  )
})

await test('RPC 계약의 경로와 이름은 비어 있지 않고 서로 겹치지 않는다', () => {
  assert.equal(channel, '/api')
  const names = Object.values(methods)
  assert.equal(new Set(names).size, names.length)
  assert.ok(names.every((value) => value.startsWith('dungsil-forge-chip/')))
  assert.equal(new Set(mergeMethods).size, mergeMethods.length)
  assert.deepEqual([...mergeMethods].sort(), ['merge', 'rebase', 'squash'])
})
