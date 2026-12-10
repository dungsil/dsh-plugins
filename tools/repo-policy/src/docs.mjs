import { globToRegExp, listRepoFiles } from './files.mjs'

/** Markdown files that may exist in the repository. Extend only when a user asks for a new document. */
export const DOC_ALLOWLIST = [
  '**/README.md',
  '**/README.*.md',
  '**/CHANGELOG.md',
  '**/AGENTS.md',
  '**/LICENSE*',
  '.github/**',
  '.agents/skills/**',
  'packages/*/skills/**',
  'packages/*/agents/**',
  'packages/*/DSH.md',
  'deprecated/**',
]

export const DOC_MESSAGE =
  '새 문서 파일은 사용자가 요청한 경우에만 추가합니다. 요청받았다면 tools/repo-policy의 허용 목록을 갱신하세요. 작업 보고와 검증 결과는 대화 응답이나 PR 본문에 씁니다.'

const ALLOWED = DOC_ALLOWLIST.map(globToRegExp)

export function isAllowedDoc(file) {
  return ALLOWED.some((pattern) => pattern.test(file))
}

export function checkDocs(files) {
  return files
    .filter((file) => /\.(?:md|mdx|markdown)$/iu.test(file) && !isAllowedDoc(file))
    .map((file) => ({ file, message: DOC_MESSAGE }))
}

export function runDocs(root) {
  return checkDocs(listRepoFiles(root))
}
