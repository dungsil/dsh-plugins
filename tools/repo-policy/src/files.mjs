import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const HANGUL = /\p{Script=Hangul}/u

export function hasHangul(text) {
  return HANGUL.test(text)
}

export function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

/** Tracked and untracked-but-not-ignored files that still exist in the working tree. */
export function listRepoFiles(root) {
  const output = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
  const files = [...new Set(output.split('\0').filter(Boolean))]
  return files.filter((file) => existsSync(join(root, file))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

const TEST_FILE = /(?:\.(?:test|spec)\.[cm]?[jt]sx?|(?:^|\/)test\/.*\.(?:[cm]?[jt]s|[jt]sx))$/u

export function isTestFile(file) {
  return !file.startsWith('deprecated/') && TEST_FILE.test(file)
}

/** Converts a repository glob (`*`, `**`) to an anchored regular expression. */
export function globToRegExp(glob) {
  let source = ''
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]
    if (char === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') {
        source += '(?:.*/)?'
        index += 2
      } else {
        source += '.*'
        index += 1
      }
    } else if (char === '*') {
      source += '[^/]*'
    } else {
      source += char.replace(/[.+?^${}()|[\]\\]/gu, '\\$&')
    }
  }
  return new RegExp(`^${source}$`, 'u')
}
