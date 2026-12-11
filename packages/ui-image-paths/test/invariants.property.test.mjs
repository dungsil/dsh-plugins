import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import * as host from '../dist/index.js'

const key = 'dungsil.imageDirectories'

await test('작업 디렉터리 변경을 모두 순서대로 쌓고 세션 목록 요약에는 넣지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.string(), { maxLength: 5 }), async (changes) => {
      const ctx = new Context()
      try {
        await ctx.plugin(SessionProjections)
        const session = Session.create('image-history', [], {
          id: 'image-history',
          version: 4,
          createdAt: 1,
          cwd: '/project',
          isSeeded: false,
        })
        for (const cwd of changes) session.append('working-directory/change', { cwd })
        await ctx.plugin(host)
        const expected = [{ seq: -1, cwd: '/project' }, ...changes.map((cwd, index) => ({ seq: index + 1, cwd }))]
        assert.deepEqual(ctx.sessionProjections.snapshot(session).values[key], expected)
        assert.equal(ctx.sessionProjections.summaryKeys().has(key), false)
        // 마지막 변경 이후의 상대 이미지는 마지막 cwd로 풀린다.
        const last = expected.at(-1)
        assert.equal(last.cwd, changes.at(-1) ?? '/project')
      } finally {
        await ctx.fiber.dispose()
      }
    }),
    { numRuns: 15 }
  )
})
