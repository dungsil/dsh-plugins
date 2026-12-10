import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './files.mjs'

export const VERSION_MESSAGE = '버전은 CI 릴리스가 변경합니다. package.json의 version을 수동으로 바꾸지 않습니다.'
const MANIFEST = /^(?:packages|tools)\/[^/]+\/package\.json$/u

/** Compares manifests before and after a change; new or removed manifests are ignored. */
export function checkVersionChange(file, before, after) {
  if (before === undefined || after === undefined) return []
  const previous = JSON.parse(before).version
  const current = JSON.parse(after).version
  if (previous === current) return []
  return [{ file, message: `version이 ${previous}에서 ${current}(으)로 바뀌었습니다. ${VERSION_MESSAGE}` }]
}

/**
 * Returns `{ violations, notice }`. Release commits on main (`push` events) and checkouts without the
 * comparison base are skipped with a notice.
 */
export function runVersions(root, { base = 'origin/main', env = process.env } = {}) {
  if (env.GITHUB_EVENT_NAME === 'push') {
    return { violations: [], notice: 'push 이벤트에서는 릴리스 커밋이 버전을 바꾸므로 versions 검사를 건너뜁니다.' }
  }
  let mergeBase
  try {
    mergeBase = git(root, ['merge-base', base, 'HEAD']).trim()
  } catch {
    return { violations: [], notice: `비교 기준 ${base}을(를) 찾을 수 없어 versions 검사를 건너뜁니다.` }
  }
  const changed = git(root, ['diff', '--name-only', '--no-renames', '-z', mergeBase, '--'])
    .split('\0')
    .filter((file) => MANIFEST.test(file))
  const violations = []
  for (const file of changed) {
    let before
    try {
      before = git(root, ['show', `${mergeBase}:${file}`])
    } catch {
      before = undefined
    }
    const path = join(root, file)
    const after = existsSync(path) ? readFileSync(path, 'utf8') : undefined
    violations.push(...checkVersionChange(file, before, after))
  }
  return { violations }
}
