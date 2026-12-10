import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { isTestFile, listRepoFiles } from './files.mjs'
import { maskNonCode } from './source.mjs'

export const SCRIPTS_MESSAGE =
  'scripts/를 위한 테스트는 커밋하지 않습니다. 검증용 테스트는 일회용으로 실행한 뒤 삭제합니다.'

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])([^'"`]+)\1/gu

/** Only top-level `.mjs` entry points may live in scripts/. */
export function checkScriptsLayout(files) {
  const violations = []
  for (const file of files) {
    if (!file.startsWith('scripts/')) continue
    if (!/^scripts\/[^/]+\.mjs$/u.test(file)) {
      violations.push({ file, message: `scripts/에는 최상위 .mjs 파일만 둡니다. ${SCRIPTS_MESSAGE}` })
    } else if (/\.(?:test|spec)\.mjs$/u.test(file)) {
      violations.push({ file, message: SCRIPTS_MESSAGE })
    }
  }
  return violations
}

/** Rejects test files that import the repository-level scripts/ directory. */
export function checkTestImports(file, source) {
  const violations = []
  const masked = maskNonCode(source)
  for (const match of source.matchAll(IMPORT)) {
    // Skip import-like text inside strings, comments and templates (e.g. test fixtures).
    if (masked[match.index] !== source[match.index]) continue
    const specifier = match[2]
    // Repository file paths always use `/`, so resolve them with posix rules on every platform.
    const resolved = specifier.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), specifier)) : specifier
    if (resolved.startsWith('scripts/') || specifier.includes('/scripts/')) {
      violations.push({ file, message: `${specifier}을(를) 가져옵니다. ${SCRIPTS_MESSAGE}` })
    }
  }
  return violations
}

export function runScriptsTests(root) {
  const files = listRepoFiles(root)
  return [
    ...checkScriptsLayout(files),
    ...files.filter(isTestFile).flatMap((file) => checkTestImports(file, readFileSync(join(root, file), 'utf8'))),
  ]
}
