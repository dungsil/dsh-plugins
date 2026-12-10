import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { checkDocs, runDocs } from '../src/docs.mjs'
import { checkScriptsLayout, checkTestImports, runScriptsTests } from '../src/scripts-tests.mjs'
import { checkVersionChange, runVersions } from '../src/versions.mjs'

function createRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'repo-policy-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' })
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'policy@example.invalid')
  git('config', 'user.name', 'policy')
  git('config', 'commit.gpgsign', 'false')
  return { root, git, write }
}

await test('허용 목록에 있는 Markdown만 통과시킨다', () => {
  const files = [
    'README.md',
    'packages/a/README.ko.md',
    'packages/a/CHANGELOG.md',
    'AGENTS.md',
    '.github/pull_request_template.md',
    'packages/a/skills/x/SKILL.md',
    'packages/a/agents/b.md',
    'packages/a/DSH.md',
    '.agents/skills/x/SKILL.md',
    'deprecated/old/NOTES.md',
    'packages/a/verification/2026-01-01.md',
    'NOTES.md',
    'docs/plan.md',
    'packages/a/src/index.ts',
  ]
  assert.deepEqual(
    checkDocs(files).map(({ file }) => file),
    ['packages/a/verification/2026-01-01.md', 'NOTES.md', 'docs/plan.md']
  )
})

await test('추적하지 않았지만 무시되지 않은 Markdown도 검사한다', (t) => {
  const { root, write } = createRepo(t)
  write('.gitignore', 'ignored/\n')
  write('plan.md', '# 계획')
  write('ignored/plan.md', '# 무시')
  assert.deepEqual(
    runDocs(root).map(({ file }) => file),
    ['plan.md']
  )
})

await test('scripts에는 최상위 mjs 파일만 허용한다', () => {
  const violations = checkScriptsLayout([
    'scripts/lint.mjs',
    'scripts/lint.test.mjs',
    'scripts/test/lint.mjs',
    'scripts/helper.js',
  ])
  assert.deepEqual(
    violations.map(({ file }) => file),
    ['scripts/lint.test.mjs', 'scripts/test/lint.mjs', 'scripts/helper.js']
  )
})

await test('테스트가 저장소 scripts를 가져오면 거부하고 문자열 픽스처는 무시한다', () => {
  assert.equal(checkTestImports('tools/x/test/a.test.mjs', "import { x } from '../../../scripts/lint.mjs'").length, 1)
  assert.equal(checkTestImports('tools/x/test/a.test.mjs', "await import('/repo/scripts/lint.mjs')").length, 1)
  assert.deepEqual(checkTestImports('tools/x/test/a.test.mjs', "import { x } from '../src/scripts.mjs'"), [])
  assert.deepEqual(
    checkTestImports('tools/x/test/a.test.mjs', 'const fixture = "import x from \'../scripts/a.mjs\'"'),
    []
  )
})

await test('저장소의 scripts 테스트 파일을 찾는다', (t) => {
  const { root, write } = createRepo(t)
  write('scripts/lint.mjs', '')
  write('scripts/lint.test.mjs', '')
  write('tools/x/test/a.test.mjs', "import '../../../scripts/lint.mjs'\n")
  assert.deepEqual(
    runScriptsTests(root).map(({ file }) => file),
    ['scripts/lint.test.mjs', 'tools/x/test/a.test.mjs']
  )
})

await test('version 필드가 바뀐 manifest만 거부하고 새 manifest는 건너뛴다', () => {
  const manifest = (version) => JSON.stringify({ name: 'a', version })
  assert.deepEqual(checkVersionChange('a/package.json', manifest('1.0.0'), manifest('1.0.0')), [])
  assert.deepEqual(checkVersionChange('a/package.json', undefined, manifest('1.0.0')), [])
  assert.match(checkVersionChange('a/package.json', manifest('1.0.0'), manifest('1.1.0'))[0].message, /CI 릴리스/u)
})

await test('비교 기준 이후 작업 트리에서 바뀐 패키지 버전을 찾는다', (t) => {
  const { root, git, write } = createRepo(t)
  write('packages/a/package.json', JSON.stringify({ name: 'a', version: '0.1.0' }))
  write('packages/b/package.json', JSON.stringify({ name: 'b', version: '0.1.0' }))
  git('add', '.')
  git('commit', '-q', '-m', 'chore: 시작한다')
  git('branch', 'base')
  write('packages/a/package.json', JSON.stringify({ name: 'a', version: '0.2.0' }))
  write('packages/b/package.json', JSON.stringify({ name: 'b', version: '0.1.0', private: true }))
  const { violations } = runVersions(root, { base: 'base', env: {} })
  assert.deepEqual(
    violations.map(({ file }) => file),
    ['packages/a/package.json']
  )
})

await test('push 이벤트나 비교 기준이 없으면 버전 검사를 건너뛴다', (t) => {
  const { root, git, write } = createRepo(t)
  write('README.md', '')
  git('add', '.')
  git('commit', '-q', '-m', 'chore: 시작한다')
  assert.match(runVersions(root, { base: 'main', env: { GITHUB_EVENT_NAME: 'push' } }).notice, /push/u)
  assert.match(runVersions(root, { base: 'origin/main', env: {} }).notice, /origin\/main/u)
})
