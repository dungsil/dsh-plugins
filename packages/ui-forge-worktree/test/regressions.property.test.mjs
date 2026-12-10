import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { rowsOf } from '../src/menu.ts'

const t = (key) => key
const branchArb = fc.oneof(fc.constant(null), fc.string({ minLength: 1 }))
const pathArb = fc.string().map((value) => `/repo/${value}`)
const listArb = fc
  .uniqueArray(fc.record({ path: pathArb, branch: branchArb }), { selector: (entry) => entry.path, maxLength: 10 })
  .chain((worktrees) =>
    fc.constantFrom('/repo', ...worktrees.map((entry) => entry.path)).map((current) => ({
      origin: { branch: 'main', directory: '/repo', root: '/repo' },
      current,
      worktrees,
    }))
  )
const inputArb = fc.record({
  blocked: fc.boolean(),
  list: fc.oneof(fc.constant(undefined), listArb),
  listError: fc.boolean(),
  requested: fc.boolean(),
  visibleCount: fc.nat({ max: 12 }),
})

// 46763ff: 위로 열리는 메뉴는 트리거에 가까운 순서로 행을 만들고 페이지를 벗어난 현재 항목을 유지한다.
await test('메뉴 행은 항상 원래 체크아웃과 새 워크트리 행으로 끝나고 상태를 그대로 반영한다', () => {
  fc.assert(
    fc.property(inputArb, (input) => {
      const rows = rowsOf({ ...input, t })
      const fresh = rows.at(-1)
      const origin = rows.at(-2)
      assert.equal(fresh.id, 'new')
      assert.equal(fresh.kind, 'new')
      assert.equal(fresh.current, input.requested)
      assert.equal(fresh.disabled, input.blocked)
      assert.equal(origin.id, 'origin')
      assert.equal(origin.kind, 'origin')
      const atOrigin = input.list === undefined || input.list.current === input.list.origin.root
      assert.equal(origin.current, !input.requested && atOrigin)
      assert.equal(origin.badge, atOrigin ? 'current' : 'origin')
      assert.equal(new Set(rows.map((row) => row.id)).size, rows.length)
      assert.deepEqual(rowsOf({ ...input, t }), rows)
    }),
    { numRuns: 200 }
  )
})

await test('메뉴 행은 조회 중·실패에는 안내 행만, 성공에는 페이지와 현재 항목만 나열한다', () => {
  fc.assert(
    fc.property(inputArb, (input) => {
      const rows = rowsOf({ ...input, t })
      if (input.list === undefined || input.listError) {
        assert.equal(rows[0].kind, 'info')
        assert.equal(rows[0].disabled, true)
        assert.equal(rows[0].text, input.listError ? 'worktreesUnavailable' : 'worktreesLoading')
        assert.ok(!rows.some((row) => row.kind === 'existing' || row.kind === 'more'))
        return
      }
      const entries = input.list.worktrees.filter((entry) => entry.branch !== null || entry.path === input.list.current)
      const visible = entries.slice(0, input.visibleCount)
      const attached = entries.find((entry) => entry.path === input.list.current)
      if (attached !== undefined && !visible.some((entry) => entry.path === attached.path)) visible.push(attached)
      const existing = rows.filter((row) => row.kind === 'existing')
      assert.deepEqual(
        existing.map((row) => row.path),
        visible.toReversed().map((entry) => entry.path)
      )
      assert.ok(existing.every((row) => row.current === (!input.requested && row.path === input.list.current)))
      assert.equal(
        rows.some((row) => row.kind === 'more'),
        entries.length > input.visibleCount
      )
      if (entries.length > input.visibleCount) assert.equal(rows[0].kind, 'more')
    }),
    { numRuns: 200 }
  )
})
