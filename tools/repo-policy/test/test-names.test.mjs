import assert from 'node:assert/strict'
import test from 'node:test'
import { checkTestNamesInSource, extractTestNames } from '../src/test-names.mjs'

const check = (source) => checkTestNamesInSource('a.test.mjs', source)

await test('한국어 평서형 이름을 통과시킨다', () => {
  const source = [
    "test('설정을 저장한다', () => {})",
    'describe("PR 목록은 비어 있지 않다", () => {})',
    "await t.test('OAuth 토큰 없이 요청하지 않는다', () => {})",
    'it.skip(`SHA는 40자이다`, () => {})',
  ].join('\n')
  assert.deepEqual(check(source), [])
})

await test('영어 이름과 마침표와 평서형이 아닌 어미를 보고한다', () => {
  const violations = check(
    ["test('saves settings', () => {})", "test('설정을 저장한다.', () => {})", "test('설정 저장', () => {})"].join('\n')
  )
  assert.equal(violations.length, 3)
  assert.match(violations[0].message, /한국어가 없습니다/u)
  assert.match(violations[1].message, /마침표/u)
  assert.match(violations[2].message, /'~다'/u)
  assert.equal(violations[2].file, 'a.test.mjs:3')
  assert.match(violations[0].message, /코드 식별자·제품명/u)
})

await test('템플릿 리터럴은 보간을 뺀 문자열 부분만 검사한다', () => {
  assert.deepEqual(check('for (const x of xs) test(`${x} 값을 거부한다`, () => {})'), [])
  assert.equal(check('test(`${x} rejects`, () => {})').length, 1)
  assert.deepEqual(check('test(`${name}`, () => {})').length, 1)
})

await test('문자열과 주석 안의 호출 모양은 테스트 이름으로 보지 않는다', () => {
  const source = [
    "// test('english comment')",
    'const fixture = "test(\'english fixture\')"',
    'const pattern = /test\\(/u',
    "test('실제 테스트만 찾는다', () => {})",
  ].join('\n')
  assert.deepEqual(
    extractTestNames(source).map(({ name }) => name),
    ['실제 테스트만 찾는다']
  )
})

await test('다른 객체의 test 메서드와 문자열이 아닌 인자는 건너뛴다', () => {
  assert.deepEqual(extractTestNames("regex.test('abc'); test(name, () => {})"), [])
})
