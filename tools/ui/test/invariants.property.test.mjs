import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { Window } from 'happy-dom'
import { countParts, countText } from '../src/count.ts'
import { localizedCopy, localizedLanguage } from '../src/client.ts'

const window = new Window()
Object.assign(globalThis, { document: window.document, NodeFilter: window.NodeFilter })
const { createExactCountMarker } = await import('../src/count-dom.ts')

const EXACT = /\s\((\d{1,3}(?:,\d{3})+)\)/g

await test('countParts는 임의의 수와 언어에서 예외 없이 일관된 표시를 돌려준다', () => {
  fc.assert(
    fc.property(
      fc.oneof(
        fc.integer(),
        fc.double({ noNaN: false, noDefaultInfinity: false }),
        fc.constantFrom(NaN, Infinity, -Infinity)
      ),
      fc.string(),
      (count, language) => {
        // -0 is a known counterexample, recorded separately as a todo test below.
        fc.pre(!Object.is(count, -0))
        const parts = countParts(count, language)
        const valid = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
        if (!valid) {
          assert.deepEqual(parts, { compact: '—' })
          assert.equal(countText(parts), '—')
          return
        }
        if (parts.exact === undefined) assert.equal(countText(parts), parts.compact)
        else {
          assert.equal(parts.exact, new Intl.NumberFormat('en').format(count))
          assert.notEqual(parts.compact, parts.exact)
          assert.equal(countText(parts), `${parts.compact} (${parts.exact})`)
        }
        const thousands = /^(\d+(?:\.\d)?)K$/.exec(parts.compact)
        if (thousands) assert.ok(Number(thousands[1]) < 1000, `${count} -> ${parts.compact}`)
        if (count < 10_000) assert.equal(parts.exact, undefined)
      }
    )
  )
})

await test(
  'countParts는 음의 0을 0과 같게 표시한다',
  { todo: "반례: countParts(-0, '')가 { compact: '0', exact: '-0' }를 돌려줘 0 (-0)으로 표시한다" },
  () => {
    assert.deepEqual(countParts(-0, ''), countParts(0, ''))
  }
)

await test('countParts는 1000 미만을 언어와 무관하게 그대로 표시한다', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 999 }), fc.string({ minLength: 1 }), (count, language) => {
      assert.deepEqual(countParts(count, language), { compact: String(count) })
    })
  )
})

await test('countParts의 한국어 표기는 만 단위로 반올림하며 경계에서 다음 단위로 올린다', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 99_999_999 }), (count) => {
      const { compact, exact } = countParts(count, 'ko-KR')
      if (count < 10_000) {
        assert.equal(exact, undefined)
        return
      }
      assert.equal(exact, new Intl.NumberFormat('en').format(count))
      assert.match(compact, /[만억]$/)
      assert.doesNotMatch(compact, /^0/)
    })
  )
})

await test('count 마커는 임의의 텍스트에서 정확한 수 개수만큼만 분리하고 문구를 보존한다', () => {
  fc.assert(
    fc.property(fc.string(), (text) => {
      const element = document.createElement('span')
      element.textContent = text
      document.body.replaceChildren(element)
      const marker = createExactCountMarker()
      const expected = (text.match(EXACT) ?? []).length
      marker.mark([element])
      assert.equal(element.querySelectorAll('[data-dsh-count-exact]').length, expected)
      assert.equal(element.textContent, text)
      marker.mark([element])
      assert.equal(element.querySelectorAll('[data-dsh-count-exact]').length, expected)
      assert.equal(element.textContent, text)
      marker.restore()
      assert.equal(element.textContent, text)
      if (text !== '') assert.equal(element.childNodes.length, 1)
    })
  )
})

await test('count 마커는 소유자가 텍스트를 바꾸면 이전 분리를 버리고 restore는 소유자의 노드를 되돌린다', () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1 }), fc.string(), (first, second) => {
      const element = document.createElement('span')
      element.textContent = first
      document.body.replaceChildren(element)
      const owned = element.firstChild
      const marker = createExactCountMarker()
      marker.mark([element])
      owned.nodeValue = second
      marker.mark([element])
      assert.equal(element.textContent, second)
      assert.equal(element.querySelectorAll('[data-dsh-count-exact]').length, (second.match(EXACT) ?? []).length)
      marker.restore()
      assert.equal(element.firstChild, owned)
      assert.equal(owned.nodeValue, second)
    })
  )
})

const languages = fc.uniqueArray(fc.constantFrom('en', 'ko', 'zh', 'ja', 'pt-BR'), { minLength: 1 })
const languageRecord = (keys) => Object.fromEntries(keys.map((key) => [key, `${key}-copy`]))

await test('localizedLanguage는 아는 주 언어 접두사를 찾고 없으면 대체 키를 쓴다', () => {
  fc.assert(
    fc.property(languages, fc.string(), (keys, language) => {
      const record = languageRecord(keys)
      const primary = language.toLowerCase().split(/[-_]/)[0]
      const selected = localizedLanguage(record, language)
      assert.equal(selected, Object.hasOwn(record, primary) ? primary : 'en')
      assert.equal(localizedCopy(record, language), record[selected])
    })
  )
})

await test(
  'localizedCopy는 대체 키가 없는 레코드에서도 정의된 값을 돌려준다',
  // 반례: 기본 대체 키 'en'이 레코드에 없으면 localizedLanguage는 키가 아닌 'en'을 돌려주고 localizedCopy는 undefined이다.
  { todo: '반례: localizedCopy({ ko: "안녕" }, "fr")가 undefined를 돌려준다' },
  () => {
    assert.equal(localizedLanguage({ ko: '안녕' }, 'fr'), 'ko')
    assert.equal(localizedCopy({ ko: '안녕' }, 'fr'), '안녕')
  }
)
