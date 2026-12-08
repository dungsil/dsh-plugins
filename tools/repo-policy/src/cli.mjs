import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { checkCommitMessage, checkPrBody } from './commit-msg.mjs'
import { runDocs } from './docs.mjs'
import { runIcons } from './icons.mjs'
import { runLocales } from './locales.mjs'
import { runScriptsTests } from './scripts-tests.mjs'
import { runTestNames } from './test-names.mjs'
import { runVersions } from './versions.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

const USAGE = `Usage: node tools/repo-policy/src/cli.mjs [command]

Commands:
  all (default)              test-names, locales, icons, versions, docs, scripts-tests
  test-names | locales | icons | docs | scripts-tests
  versions [--base <ref>]
  commit-msg <file> | commit-msg --text <message>
  pr-title --text <title>
  pr-body --text <body>`

function report(violations) {
  for (const { file, message } of violations) console.error(`${file}: ${message}`)
  return violations.length === 0 ? 0 : 1
}

function versions(base) {
  const { violations, notice } = runVersions(ROOT, base ? { base } : undefined)
  if (notice) console.log(notice)
  return violations
}

const CHECKS = {
  'test-names': () => runTestNames(ROOT),
  locales: () => runLocales(ROOT),
  icons: () => runIcons(ROOT),
  versions: ({ base }) => versions(base ?? process.env.TURBO_SCM_BASE),
  docs: () => runDocs(ROOT),
  'scripts-tests': () => runScriptsTests(ROOT),
}

function textCommand(name, check, values, positionals) {
  let text = values.text
  if (text === undefined) {
    if (positionals.length !== 1) throw new Error(`${name}: 파일 경로나 --text가 필요합니다.`)
    text = readFileSync(positionals[0], 'utf8')
  }
  const errors = check(text)
  for (const error of errors) console.error(`${name}: ${error}`)
  return errors.length === 0 ? 0 : 1
}

export function main(argv) {
  const [command = 'all', ...rest] = argv
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { text: { type: 'string' }, base: { type: 'string' }, help: { type: 'boolean' } },
  })
  if (command === '--help' || command === '-h' || values.help) {
    console.log(USAGE)
    return 0
  }
  if (command === 'commit-msg') return textCommand('commit-msg', checkCommitMessage, values, positionals)
  if (command === 'pr-title') {
    return textCommand('pr-title', (text) => checkCommitMessage(text, { titleOnly: true }), values, positionals)
  }
  if (command === 'pr-body') return textCommand('pr-body', checkPrBody, values, positionals)
  if (command === 'all') {
    return report(Object.values(CHECKS).flatMap((check) => check(values)))
  }
  const check = CHECKS[command]
  if (!check) {
    console.error(USAGE)
    return 2
  }
  return report(check(values))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
