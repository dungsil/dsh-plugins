import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { findByClass, findByType, mount, openReview, request, settle, submitReview, texts } from './client-harness.mjs'
import { styles } from '../src/pull-requests-styles.ts'

// 9a2fb14 fix(forge-pulls): a completed review action triggers exactly one
// follow-up read and its notice survives until that read settles; a failed
// action never triggers a read and never retries the write.
await test('완료된 리뷰 액션은 정확히 한 번 재조회하고 실패한 액션은 재조회하거나 재시도하지 않는다', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom('comment', 'approve', 'request_changes'),
      fc.constantFrom('ok', 'error', 'reject'),
      async (action, outcome) => {
        const fixture = mount()
        try {
          await openReview(fixture)
          findByClass(fixture.render(), 'dsh-forge-pulls-picker')[0].onChange(action)
          findByType(fixture.render(), 'textarea')[0].onChange({ target: { value: '검토 의견' } })
          const before = fixture.calls.length
          submitReview(fixture.render())
          assert.equal(fixture.calls.length, before + 1)
          assert.equal(fixture.calls.at(-1).payload.action, action)
          if (outcome === 'ok') fixture.calls.at(-1).resolve({ ok: true })
          else if (outcome === 'error') fixture.calls.at(-1).resolve({ ok: false, error: { code: 'command_failed' } })
          else fixture.calls.at(-1).reject(new Error('connection lost'))
          await settle()
          if (outcome === 'ok') {
            assert.equal(fixture.calls.length, before + 2)
            assert.equal(fixture.calls.at(-1).payload.action, undefined)
            assert.equal(fixture.calls.at(-1).payload.summary, false)
            assert.ok(texts(fixture.render()).includes('Action completed.'))
            fixture.calls.at(-1).resolve({ ok: true, value: request(42) })
            await settle()
            assert.ok(!texts(fixture.render()).includes('Action completed.'))
          } else {
            assert.equal(fixture.calls.length, before + 1)
            assert.ok(!texts(fixture.render()).includes('Action completed.'))
          }
        } finally {
          fixture.dispose()
        }
      }
    ),
    { numRuns: 12 }
  )
})

// 2b3d8a0 fix(ui): font sizes use DSH design-resource tokens instead of raw px.
await test('패널 스타일의 모든 글자 크기는 DSH 디자인 토큰을 사용한다', () => {
  const values = [...styles.matchAll(/font-size:\s*([^;}]+)/g)].map((match) => match[1].trim())
  assert.ok(values.length > 0)
  fc.assert(
    fc.property(fc.constantFrom(...values), (value) => /^var\(--dsw-[\w-]+\)$/.test(value)),
    { numRuns: values.length * 2 }
  )
})

// 2b3d8a0 fix(ui): the conversation dock slot declares its order explicitly.
await test('대화 입력 독의 PR 링크 슬롯은 정렬 순서를 명시한다', () => {
  const fixture = mount()
  try {
    assert.equal(fixture.slotOptions.get('conversation.input.dock:dungsil-forge-pulls-links').order, 30)
  } finally {
    fixture.dispose()
  }
})
