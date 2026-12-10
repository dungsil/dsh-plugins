import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasHangul, isTestFile, listRepoFiles } from './files.mjs'
import { maskNonCode } from './source.mjs'

export const TEST_NAME_RULE =
  '테스트 이름은 한국어 평서형 현재 시제로 쓰고 마침표를 찍지 않습니다. 코드 식별자·제품명(PR, SHA, OAuth, GitHub 등)은 원문을 유지하고 never/without/only 같은 조건과 부정을 번역문에 남깁니다.'

const CALL = /(?<![\w$.])(?:(?:test|describe|it|suite)|t\.test)(?:\.(?:skip|only|todo))*\s*\(/gu

function unescape(raw) {
  return raw.replace(/\\(.)/gsu, '$1')
}

function readLiteral(source, masked, start) {
  const quote = source[start]
  if (quote === "'" || quote === '"') {
    let index = start + 1
    while (index < source.length && source[index] !== quote && source[index] !== '\n') {
      index += source[index] === '\\' ? 2 : 1
    }
    return { parts: [unescape(source.slice(start + 1, index))] }
  }
  if (quote !== '`') return undefined
  const parts = []
  let part = ''
  let index = start + 1
  while (index < source.length) {
    const char = source[index]
    if (char === '\\') {
      part += source[index + 1] ?? ''
      index += 2
    } else if (char === '`') {
      break
    } else if (char === '$' && source[index + 1] === '{') {
      parts.push(part)
      part = ''
      let depth = 0
      index += 2
      while (index < masked.length) {
        if (masked[index] === '{') depth++
        else if (masked[index] === '}' && depth-- === 0) break
        index++
      }
      index++
    } else {
      part += char
      index++
    }
  }
  parts.push(part)
  return { parts }
}

/** Returns the string-literal first arguments of test calls in a source file. */
export function extractTestNames(source) {
  const masked = maskNonCode(source)
  const names = []
  for (const match of masked.matchAll(CALL)) {
    let start = match.index + match[0].length
    while (start < source.length && /\s/u.test(source[start])) start++
    const literal = readLiteral(source, masked, start)
    if (!literal) continue
    const line = source.slice(0, match.index).split('\n').length
    names.push({ ...literal, name: literal.parts.join('${…}'), line })
  }
  return names
}

/** Returns the reasons why a test name breaks the naming rule. */
export function checkTestName(parts) {
  const reasons = []
  if (!parts.some(hasHangul)) reasons.push('한국어가 없습니다')
  const last = parts.at(-1) ?? ''
  if (last !== '') {
    if (last.endsWith('.')) reasons.push('마침표로 끝납니다')
    else if (!last.endsWith('다')) reasons.push("평서형 '~다'로 끝나지 않습니다")
  }
  return reasons
}

export function checkTestNamesInSource(file, source) {
  const violations = []
  for (const { parts, name, line } of extractTestNames(source)) {
    const reasons = checkTestName(parts)
    if (reasons.length === 0) continue
    violations.push({
      file: `${file}:${line}`,
      message: `테스트 이름 "${name}": ${reasons.join(', ')}. ${TEST_NAME_RULE}`,
    })
  }
  return violations
}

export function runTestNames(root) {
  return listRepoFiles(root)
    .filter(isTestFile)
    .flatMap((file) => checkTestNamesInSource(file, readFileSync(join(root, file), 'utf8')))
}
