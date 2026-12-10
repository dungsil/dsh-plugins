import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { directoryInput, directoryModel, directoryPath } from '../src/model.ts'
import { abbreviateHomePath } from '../src/path.ts'

const separator = (path, index) => path[index] === '/' || path[index] === '\\'

await test('홈 경로 축약은 홈 자체와 구분자 뒤의 하위 경로에만 적용한다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), (path, home) => {
      const actual = abbreviateHomePath(path, home)
      const root = home.replace(/[\\/]+$/u, '')
      if (!root) {
        assert.equal(actual, path)
        return
      }
      if (path === root) {
        assert.equal(actual, '~')
        return
      }
      if (path.startsWith(root) && separator(path, root.length)) {
        assert.equal(actual, `~${path.slice(root.length)}`)
        return
      }
      assert.equal(actual, path)
    }),
    { numRuns: 300 }
  )
})

await test('홈 경로 축약은 두 번 적용해도 같은 결과를 낸다', () => {
  fc.assert(
    fc.property(fc.string(), fc.option(fc.string(), { nil: undefined }), (path, home) => {
      const once = abbreviateHomePath(path, home)
      assert.equal(abbreviateHomePath(once, home), once)
    }),
    { numRuns: 300 }
  )
})

await test('경로 판정은 공백만 다른 값을 자르지 않고 원래 문자열을 그대로 돌려준다', () => {
  fc.assert(
    fc.property(fc.anything(), (value) => {
      const actual = directoryPath(value)
      if (typeof value !== 'string' || value.trim() === '') assert.equal(actual, null)
      else assert.equal(actual, value)
    }),
    { numRuns: 300 }
  )
})

await test('인수 표시는 임의의 문자열에서 예외 없이 cd 문자열만 그대로 꺼낸다', () => {
  fc.assert(
    fc.property(fc.string(), (input) => {
      const actual = directoryInput(input)
      let parsed
      try {
        parsed = JSON.parse(input)
      } catch {
        assert.equal(actual, input)
        return
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        assert.equal(actual, input)
        return
      }
      if (!('cd' in parsed)) {
        assert.equal(actual, null)
        return
      }
      assert.equal(actual, typeof parsed.cd === 'string' ? directoryPath(parsed.cd) : input)
    }),
    { numRuns: 300 }
  )
})

await test('중단 표시는 실패 여부와 관계없이 결과 상태를 중단으로 정한다', () => {
  const args = { text: (key) => (key === 'cd' ? '..' : undefined) }
  fc.assert(
    fc.property(
      fc.boolean(),
      fc.boolean(),
      fc.constantFrom(undefined, 'interrupted', 'ENOENT'),
      fc.boolean(),
      (isError, hasError, code, stopped) => {
        const block = {
          args,
          content: [],
          isError,
          ...(hasError ? { error: { code } } : {}),
          meta: { stopped },
        }
        const state = directoryModel({ phase: 'result', block }).state
        if ((hasError && code === 'interrupted') || stopped) assert.equal(state, 'stopped')
        else assert.equal(state, isError ? 'error' : 'ok')
      }
    ),
    { numRuns: 200 }
  )
})
