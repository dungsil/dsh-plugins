import assert from 'node:assert/strict'
import test from 'node:test'
import { checkCommitMessage, checkPrBody } from '../src/commit-msg.mjs'

const has = (errors, text) => errors.some((error) => error.includes(text))

await test('scope가 있는 한국어 평서문 제목을 통과시킨다', () => {
  assert.deepEqual(checkCommitMessage('feat(ui): 아이콘을 추가한다'), [])
  assert.deepEqual(checkCommitMessage('fix: 오류를 고친다\n'), [])
})

await test('영어 제목과 마침표를 각각 위반으로 보고한다', () => {
  const errors = checkCommitMessage('feat: Add icon.')
  assert.equal(errors.length, 2)
  assert.ok(has(errors, '한국어'))
  assert.ok(has(errors, '마침표'))
})

await test('CI 릴리스 커밋은 한국어 없이도 통과시킨다', () => {
  assert.deepEqual(checkCommitMessage('chore(release): @dungsil/dsh-ui@1.2.3 [skip ci]'), [])
  assert.deepEqual(checkCommitMessage('chore(release): 3개 패키지를 릴리즈한다 [skip ci]'), [])
})

await test('GitHub squash merge가 붙인 끝의 PR 번호만 제거하고 검사한다', () => {
  assert.deepEqual(checkCommitMessage('feat(forge): 세션을 보관한다 (#265)'), [])
  assert.ok(has(checkCommitMessage('feat: #12 세션을 보관한다'), '이슈 번호'))
  assert.ok(has(checkCommitMessage('fix: GH-7 오류를 고친다'), '이슈 번호'))
})

await test('80자는 통과시키고 81자 subject는 거부한다', () => {
  assert.deepEqual(checkCommitMessage(`feat: ${'가'.repeat(80)}`), [])
  assert.ok(has(checkCommitMessage(`feat: ${'가'.repeat(81)}`), '81자'))
})

await test('허용하지 않는 type과 대문자 scope와 형식 오류를 거부한다', () => {
  assert.ok(has(checkCommitMessage('style: 스타일을 통일한다'), 'type'))
  assert.ok(has(checkCommitMessage('feat(UI): 아이콘을 추가한다'), 'scope'))
  assert.ok(has(checkCommitMessage('Update README.md'), '형식'))
  assert.ok(has(checkCommitMessage('feat:아이콘을 추가한다'), '형식'))
})

await test('본문 없는 breaking change를 거부하고 본문이 있으면 통과시킨다', () => {
  assert.ok(has(checkCommitMessage('feat(api)!: 설정 키를 바꾼다'), '마이그레이션'))
  assert.deepEqual(checkCommitMessage('feat(api)!: 설정 키를 바꾼다\n\n기존 키를 새 키로 옮긴다.'), [])
})

await test('본문에 해시가 없는 revert 커밋을 거부한다', () => {
  assert.ok(has(checkCommitMessage('revert: 아이콘 추가를 되돌린다\n\n문제가 있다'), '해시'))
  assert.deepEqual(checkCommitMessage('revert: 아이콘 추가를 되돌린다\n\nThis reverts commit 3d3c42e5aac5.'), [])
})

await test('본문 줄 길이는 120자로 제한하되 URL 줄은 제외한다', () => {
  const long = '가'.repeat(121)
  assert.ok(has(checkCommitMessage(`fix: 오류를 고친다\n\n${long}`), '120자'))
  assert.deepEqual(checkCommitMessage(`fix: 오류를 고친다\n\nhttps://example.com/${'a'.repeat(130)}`), [])
  assert.ok(has(checkCommitMessage('fix: 오류를 고친다\n본문'), '빈 줄'))
})

await test('git 주석과 scissors 아래 내용은 무시한다', () => {
  const message =
    'fix: 오류를 고친다\n# Please enter the commit message\n# ------------------------ >8 ------------------------\nEnglish diff.'
  assert.deepEqual(checkCommitMessage(message), [])
})

await test('merge와 fixup 커밋은 검사하지 않고 빈 메시지는 거부한다', () => {
  assert.deepEqual(checkCommitMessage("Merge branch 'main' into feature"), [])
  assert.deepEqual(checkCommitMessage('fixup! feat: Add icon.'), [])
  assert.equal(checkCommitMessage('# only comments\n').length, 1)
})

await test('PR 본문은 한국어를 요구하고 체크박스를 거부한다', () => {
  assert.deepEqual(checkPrBody('## 요약\n\n아이콘을 추가한다.\n\n- 테스트를 통과한다'), [])
  assert.ok(has(checkPrBody('## Summary\n\nAdds an icon.'), '한국어'))
  assert.ok(has(checkPrBody('## 요약\n\n- [ ] 확인한다'), '체크박스'))
  assert.ok(has(checkPrBody('## 요약\n\n* [x] 확인했다'), '체크박스'))
})

await test('템플릿 주석 안의 내용은 PR 본문 검사에서 제외한다', () => {
  assert.ok(has(checkPrBody('<!-- 한국어 안내 -->\nEnglish only'), '한국어'))
  assert.deepEqual(checkPrBody('<!-- - [ ] 예시 -->\n본문이다'), [])
})

await test('PR 제목 검사는 본문 규칙을 적용하지 않아 breaking 제목도 통과시킨다', () => {
  assert.deepEqual(checkCommitMessage('feat(ui)!: 설정 키를 바꾼다', { titleOnly: true }), [])
  assert.notDeepEqual(checkCommitMessage('feat(ui)!: 설정 키를 바꾼다'), [])
})

await test('Dependabot 의존성 커밋은 한국어 없이도 통과시킨다', () => {
  assert.deepEqual(checkCommitMessage('chore(deps-dev): bump happy-dom from 20.8.9 to 21.0.4 (#230)'), [])
  assert.deepEqual(
    checkCommitMessage('chore(deps): bump the npm_and_yarn group across 2 directories with 1 update and more'),
    []
  )
  assert.notDeepEqual(checkCommitMessage('chore(ui): bump something'), [])
})
