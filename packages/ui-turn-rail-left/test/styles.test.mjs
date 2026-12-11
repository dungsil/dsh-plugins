import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { STYLES } from '../src/styles.ts'

/** Every `selector { declarations }` block of the stylesheet, in order. */
const rules = [...STYLES.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({
  selectors: match[1]
    .split(',')
    .map((selector) => selector.trim())
    .filter(Boolean),
  declarations: Object.fromEntries(
    match[2]
      .split(';')
      .map((declaration) => declaration.trim())
      .filter(Boolean)
      .map((declaration) => {
        const index = declaration.indexOf(':')
        return [declaration.slice(0, index).trim(), declaration.slice(index + 1).trim()]
      })
  ),
}))

/** The version-specific hashed class family each DSH release uses, e.g. `SNx2jG`. */
const family = (selector) => selector.match(/\.([A-Za-z0-9]+)_/)?.[1]

await test('스타일시트는 모든 규칙을 읽을 수 있고 중괄호가 짝을 이룬다', () => {
  assert.ok(rules.length > 0)
  assert.equal((STYLES.match(/\{/g) ?? []).length, (STYLES.match(/\}/g) ?? []).length)
  for (const rule of rules) {
    assert.ok(rule.selectors.length > 0)
    assert.ok(Object.keys(rule.declarations).length > 0)
  }
})

await test('물리적 left를 정하는 규칙은 right도 함께 되돌려 RTL에서 이중 배치되지 않는다', () => {
  fc.assert(
    fc.property(fc.constantFrom(...rules), (rule) => {
      if (!('left' in rule.declarations)) return
      assert.equal(rule.declarations.right, 'auto')
    }),
    { numRuns: rules.length * 2 }
  )
})

await test('버전별 해시 클래스 계열은 모든 규칙의 선택자에 빠짐없이 함께 나온다', () => {
  const families = new Set(rules.flatMap((rule) => rule.selectors.map(family)))
  assert.ok(families.size >= 2)
  for (const rule of rules) {
    assert.deepEqual(new Set(rule.selectors.map(family)), families)
    // A selector group lists one selector per family, never the same family twice.
    assert.equal(rule.selectors.length, families.size)
  }
})
