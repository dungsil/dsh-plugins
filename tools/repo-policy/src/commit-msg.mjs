import { hasHangul } from './files.mjs'

export const COMMIT_TYPES = ['feat', 'fix', 'refactor', 'perf', 'docs', 'test', 'build', 'ci', 'chore', 'revert']
export const MAX_SUBJECT_LENGTH = 80
export const MAX_BODY_LINE_LENGTH = 120

const SCISSORS = /^# -+ >8 -+$/u
const HEADER = /^(?<type>[^(!:\s]+)(?:\((?<scope>[^)]*)\))?(?<breaking>!)?: (?<subject>.*)$/u
const SCOPE = /^[a-z][a-z0-9-]*$/u
const SQUASH_SUFFIX = / \(#\d+\)$/u
const ISSUE_REFERENCE = /#\d+|\bGH-\d+/iu
const COMMIT_HASH = /\b[0-9a-f]{7,40}\b/u
const URL = /https?:\/\//u
const SKIPPED = /^(?:Merge |fixup! |squash! |amend! )/u

function length(text) {
  return [...text].length
}

/** Removes git comment lines and everything below the scissors line. */
export function cleanCommitMessage(text) {
  const lines = []
  for (const line of text.replace(/\r\n?/gu, '\n').split('\n')) {
    if (SCISSORS.test(line)) break
    if (!line.startsWith('#')) lines.push(line)
  }
  while (lines.length > 0 && lines.at(-1).trim() === '') lines.pop()
  while (lines.length > 0 && lines[0].trim() === '') lines.shift()
  return lines
}

/** CI release commits and Dependabot updates write English subjects by design. */
const AUTOMATED_SCOPES = new Set(['release', 'deps', 'deps-dev'])

/**
 * Returns one Korean message per Conventional Commits violation.
 * @param titleOnly - a PR title has no body, so body-dependent rules do not apply.
 */
export function checkCommitMessage(text, { titleOnly = false } = {}) {
  const lines = cleanCommitMessage(text)
  if (lines.length === 0) return ['커밋 메시지가 비어 있습니다.']
  const header = lines[0].replace(SQUASH_SUFFIX, '')
  if (SKIPPED.test(header)) return []

  const match = HEADER.exec(header)
  if (!match?.groups) {
    return [`제목은 \`<type>(<scope>): <subject>\` 형식이어야 합니다: ${header}`]
  }
  const { type, scope, breaking, subject } = match.groups
  const errors = []
  if (!COMMIT_TYPES.includes(type)) {
    errors.push(`type \`${type}\`은 허용되지 않습니다. 허용: ${COMMIT_TYPES.join(', ')}`)
  }
  if (scope !== undefined && !SCOPE.test(scope)) {
    errors.push(`scope \`${scope}\`는 영문 소문자로 시작하는 소문자·숫자·하이픈이어야 합니다.`)
  }
  const automated = type === 'chore' && AUTOMATED_SCOPES.has(scope)
  if (subject.trim() === '') {
    errors.push('subject가 비어 있습니다.')
  } else {
    if (subject !== subject.trim()) errors.push('subject 앞뒤에 공백을 두지 않습니다.')
    if (!automated && !hasHangul(subject)) errors.push('subject는 한국어 평서문으로 작성합니다.')
    if (!automated && length(subject) > MAX_SUBJECT_LENGTH) {
      errors.push(`subject는 ${MAX_SUBJECT_LENGTH}자 이내로 작성합니다(현재 ${length(subject)}자).`)
    }
    if (/[.。]$/u.test(subject)) errors.push('subject 끝에 마침표를 찍지 않습니다.')
    if (ISSUE_REFERENCE.test(subject)) errors.push('커밋 제목에 이슈 번호를 넣지 않습니다.')
  }

  if (titleOnly) return errors
  if (lines.length > 1 && lines[1].trim() !== '') errors.push('제목과 본문 사이에 빈 줄을 둡니다.')
  const body = lines.slice(1)
  for (const [index, line] of body.entries()) {
    if (length(line) > MAX_BODY_LINE_LENGTH && !URL.test(line)) {
      errors.push(`본문 ${index + 2}번째 줄이 ${MAX_BODY_LINE_LENGTH}자를 넘습니다(현재 ${length(line)}자).`)
    }
  }
  const bodyText = body.join('\n').trim()
  if (breaking && bodyText === '') errors.push('호환성을 깨뜨리는 변경(`!`)은 본문에 마이그레이션 방법을 설명합니다.')
  if (type === 'revert' && !COMMIT_HASH.test(bodyText)) errors.push('revert 커밋은 본문에 원본 커밋 해시를 적습니다.')
  return errors
}

const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/gu
const TASK_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/mu

/** Checks a pull request body against .github/pull_request_template.md. */
export function checkPrBody(text) {
  const visible = text.replace(HTML_COMMENT, '')
  const errors = []
  if (!hasHangul(visible)) errors.push('PR 본문은 한국어로 작성합니다.')
  if (TASK_ITEM.test(visible))
    errors.push('PR 본문에 체크박스를 쓰지 않습니다. 결과는 문장이나 일반 목록으로 작성합니다.')
  return errors
}
