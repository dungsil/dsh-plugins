import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const REQUIRED_LOCALES = ['en', 'ko', 'zh']

/** Flattens nested message objects into dotted keys mapped to leaf values. */
export function flattenMessages(value, prefix = '', into = new Map()) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      flattenMessages(child, prefix ? `${prefix}.${key}` : key, into)
    }
  } else {
    into.set(prefix, value)
  }
  return into
}

function list(keys) {
  const shown = keys.slice(0, 5).join(', ')
  return keys.length > 5 ? `${shown} 외 ${keys.length - 5}개` : shown
}

/**
 * Checks one locale directory. `locales` maps a locale code to its parsed JSON.
 * Returns `{ file, message }` violations with paths relative to `dir`.
 */
export function checkLocaleSet(dir, locales) {
  const violations = []
  const fileOf = (locale) => `${dir}/${locale}.json`
  for (const locale of REQUIRED_LOCALES) {
    if (!(locale in locales)) {
      violations.push({
        file: fileOf(locale),
        message: `${locale} 로케일 파일이 없습니다. en, ko, zh는 모두 필요합니다.`,
      })
    }
  }
  const flat = Object.fromEntries(Object.entries(locales).map(([locale, json]) => [locale, flattenMessages(json)]))
  const english = flat.en
  if (!english) return violations
  for (const locale of REQUIRED_LOCALES) {
    const messages = flat[locale]
    if (!messages) continue
    if (locale !== 'en') {
      const missing = [...english.keys()].filter((key) => !messages.has(key))
      if (missing.length > 0) {
        violations.push({ file: fileOf(locale), message: `en에 있는 키가 없습니다: ${list(missing)}` })
      }
    }
    const empty = [...messages].filter(([, value]) => typeof value !== 'string' || value.trim() === '')
    if (empty.length > 0) {
      violations.push({
        file: fileOf(locale),
        message: `번역문이 비어 있거나 문자열이 아닙니다: ${list(empty.map(([key]) => key))}`,
      })
    }
  }
  // Some packages keep en/ko/zh UI copy in source and only extra locales in JSON, so extra locales are
  // compared with en only inside the top-level namespaces that en.json declares.
  const namespaces = new Set([...english.keys()].map((key) => key.split('.')[0]))
  for (const [locale, messages] of Object.entries(flat)) {
    if (locale === 'en') continue
    const extra = [...messages.keys()].filter(
      (key) => !english.has(key) && (REQUIRED_LOCALES.includes(locale) || namespaces.has(key.split('.')[0]))
    )
    if (extra.length > 0) {
      violations.push({ file: fileOf(locale), message: `en에 없는 키가 있습니다: ${list(extra)}` })
    }
  }
  return violations
}

/** Checks that marketplace title and description are translated for every required locale. */
export function checkMarket(file, manifest) {
  const market = manifest.market
  // `market: false` keeps a package out of the marketplace index.
  if (market === undefined || market === false) return []
  if (market === null || typeof market !== 'object') {
    return [{ file, message: 'market는 객체이거나 false여야 합니다.' }]
  }
  const violations = []
  for (const field of ['title', 'description']) {
    const value = market[field]
    if (value === null || typeof value !== 'object') {
      violations.push({ file, message: `market.${field}는 로케일별 문자열 객체여야 합니다.` })
      continue
    }
    const missing = REQUIRED_LOCALES.filter(
      (locale) => typeof value[locale] !== 'string' || value[locale].trim() === ''
    )
    if (missing.length > 0) {
      violations.push({ file, message: `market.${field}에 ${missing.join(', ')} 번역이 없습니다.` })
    }
  }
  return violations
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function runLocales(root) {
  const violations = []
  const packagesDir = join(root, 'packages')
  for (const name of readdirSync(packagesDir).sort()) {
    const manifestPath = join(packagesDir, name, 'package.json')
    if (!existsSync(manifestPath)) continue
    violations.push(...checkMarket(`packages/${name}/package.json`, readJson(manifestPath)))
    const localeDir = join(packagesDir, name, 'locale')
    if (!existsSync(localeDir)) continue
    const locales = {}
    for (const entry of readdirSync(localeDir).sort()) {
      if (!entry.endsWith('.json')) continue
      const file = `packages/${name}/locale/${entry}`
      try {
        locales[entry.slice(0, -'.json'.length)] = readJson(join(localeDir, entry))
      } catch (error) {
        violations.push({ file, message: `JSON을 읽을 수 없습니다: ${error.message}` })
      }
    }
    violations.push(...checkLocaleSet(`packages/${name}/locale`, locales))
  }
  return violations
}
