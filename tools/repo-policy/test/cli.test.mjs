import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' })

await test('commit-msg --text는 규칙을 지킨 제목에 0으로 종료한다', () => {
  const result = run('commit-msg', '--text', 'feat(ui): 아이콘을 추가한다')
  assert.equal(result.status, 0, result.stderr)
})

await test('commit-msg는 위반마다 한 줄씩 출력하고 1로 종료한다', () => {
  const result = run('commit-msg', '--text', 'feat: Add icon.')
  assert.equal(result.status, 1)
  assert.equal(result.stderr.trim().split('\n').length, 2)
})

await test('commit-msg는 git이 넘긴 메시지 파일을 읽는다', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'repo-policy-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'COMMIT_EDITMSG')
  writeFileSync(file, 'fix: 오류를 고친다\n\n# Please enter the commit message\n')
  assert.equal(run('commit-msg', file).status, 0)
})

await test('pr-body는 체크박스가 있는 본문을 거부한다', () => {
  assert.equal(run('pr-body', '--text', '## 요약\n\n- [x] 확인했다').status, 1)
  assert.equal(run('pr-body', '--text', '## 요약\n\n확인했다').status, 0)
})

await test('알 수 없는 명령에는 사용법을 출력하고 2로 종료한다', () => {
  const result = run('unknown')
  assert.equal(result.status, 2)
  assert.match(result.stderr, /Usage/u)
})
