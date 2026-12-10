import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ICON_GUIDANCE, checkIconSvg, checkSvgPlacement, pathEndpoints, runIcons } from '../src/icons.mjs'

const ROOT =
  'xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"'

const svg = (children, root = ROOT) => `<svg ${root}>\n  ${children}\n</svg>\n`
const check = (children, root) => checkIconSvg('shape.svg', svg(children, root))
const has = (errors, text) => errors.some((error) => error.includes(text))

await test('규칙을 지킨 아이콘을 통과시킨다', () => {
  assert.deepEqual(
    check(
      '<circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/><rect x="3" y="3" width="8" height="8" rx="2"/><polygon points="12 2.955 21.511 9.865 2.489 9.865"/>'
    ),
    []
  )
})

await test('lower-kebab-case가 아닌 파일명을 거부한다', () => {
  assert.ok(has(checkIconSvg('Model_Settings.svg', svg('<path d="M4 4h16"/>')), 'lower-kebab-case'))
})

await test('루트 속성이 빠지거나 다르거나 추가되면 거부한다', () => {
  assert.ok(has(check('<path d="M4 4h16"/>', ROOT.replace(' aria-hidden="true"', '')), 'aria-hidden'))
  assert.ok(has(check('<path d="M4 4h16"/>', ROOT.replace('stroke-width="2"', 'stroke-width="1.5"')), 'stroke-width'))
  assert.ok(has(check('<path d="M4 4h16"/>', `${ROOT} class="icon"`), 'class'))
})

await test('transform과 개별 색상 속성과 허용하지 않는 요소를 거부한다', () => {
  assert.ok(has(check('<path d="M4 4h16" transform="rotate(45)"/>'), 'transform'))
  assert.ok(has(check('<circle cx="12" cy="12" r="4" fill="red"/>'), 'fill'))
  assert.ok(has(check('<g><path d="M4 4h16"/></g>'), '<g>'))
  assert.ok(has(check('<use href="#a"/>'), '<use>'))
})

await test('소수점 네 자리 좌표를 거부하고 세 자리는 통과시킨다', () => {
  assert.ok(has(check('<path d="M4.1234 4h16"/>'), '4.1234'))
  assert.ok(has(check('<polyline points="4 4 8.0001 8"/>'), '8.0001'))
  assert.deepEqual(check('<path d="M4.123 4h16"/>'), [])
})

await test('rect 모서리 반경은 8px 이상이면 2이고 미만이면 1이다', () => {
  assert.deepEqual(check('<rect x="3" y="3" width="4" height="4" rx="1"/>'), [])
  assert.ok(has(check('<rect x="3" y="3" width="10" height="10" rx="1"/>'), '2이어야'))
  assert.ok(has(check('<rect x="3" y="3" width="4" height="4" rx="2"/>'), '1이어야'))
  assert.ok(has(check('<rect x="3" y="3" width="10" height="10"/>'), '모서리 반경'))
})

await test('선을 포함해 1px 여백 밖으로 나간 도형을 거부한다', () => {
  assert.ok(has(check('<circle cx="12" cy="12" r="11"/>'), '여백'))
  assert.ok(has(check('<line x1="1" y1="12" x2="22" y2="12"/>'), '여백'))
  assert.ok(has(check('<path d="M2 2l21 21"/>'), '여백'))
  assert.deepEqual(check('<circle cx="12" cy="12" r="10"/>'), [])
})

await test('path 끝점을 상대 명령과 arc 플래그까지 절대 좌표로 계산한다', () => {
  assert.deepEqual(pathEndpoints('M5 7a9 9 0 1 1-1 9M5 3v4h4'), [
    [5, 7],
    [4, 16],
    [5, 3],
    [5, 7],
    [9, 7],
  ])
  assert.deepEqual(pathEndpoints('M2 2a1 1 0 014 4z'), [
    [2, 2],
    [6, 6],
  ])
})

await test('Z 명령 뒤에 인자가 오면 멈추지 않고 오류를 던진다', () => {
  assert.throws(() => pathEndpoints('M2 2L4 4z 5 5'), /Z 명령 뒤에는 인자를 둘 수 없습니다/u)
  assert.deepEqual(pathEndpoints('M2 2L4 4zM6 6'), [
    [2, 2],
    [4, 4],
    [6, 6],
  ])
})

await test('플러그인 src 안의 SVG만 거부하고 패키지 로고는 허용한다', () => {
  const violations = checkSvgPlacement([
    'packages/a/src/icons/x.svg',
    'packages/a/icon.svg',
    'tools/ui/src/icons/x.svg',
  ])
  assert.deepEqual(
    violations.map(({ file }) => file),
    ['packages/a/src/icons/x.svg']
  )
})

await test('아이콘 규칙을 어길 때만 재사용과 Lucide 판단 지침을 함께 보고한다', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'repo-policy-icons-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q'], { cwd: root })
  await mkdir(join(root, 'tools/ui/src/icons'), { recursive: true })
  const file = join(root, 'tools/ui/src/icons/check.svg')
  await writeFile(file, svg('<path d="m4 13 5 5L20 6"/>'))
  assert.deepEqual(runIcons(root), [])
  await writeFile(file, svg('<path d="m4 13 5 5L20 6"/>', ROOT.replace('stroke-width="2"', 'stroke-width="1.5"')))
  const messages = runIcons(root).map((violation) => violation.message)
  assert.equal(messages.at(-1), ICON_GUIDANCE)
  assert.match(ICON_GUIDANCE, /lucide\.dev/u)
})
