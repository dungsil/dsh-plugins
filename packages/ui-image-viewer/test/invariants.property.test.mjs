import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { Window } from 'happy-dom'
import fc from 'fast-check'
import { conversationOpeners, isHistoryOpener, isOpener, lightboxParts } from '../src/dom.ts'

const window = new Window()
const document = window.document
test.after(() => window.happyDOM.close())

await test('isOpener는 직접 자식 이미지가 있는 버튼만 연다', () => {
  fc.assert(
    fc.property(fc.constantFrom('BUTTON', 'DIV', 'A'), fc.constantFrom('direct', 'nested', 'none'), (tag, shape) => {
      const element = document.createElement(tag)
      if (shape === 'direct') element.append(document.createElement('img'))
      if (shape === 'nested') {
        const span = document.createElement('span')
        span.append(document.createElement('img'))
        element.append(span)
      }
      assert.equal(isOpener(element), tag === 'BUTTON' && shape === 'direct')
    }),
    { numRuns: 20 }
  )
})

await test('conversationOpeners는 같은 대화의 기록 썸네일만 문서 순서대로 돌려준다', () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ inComposer: fc.boolean(), button: fc.boolean(), image: fc.boolean() }), { maxLength: 8 }),
      (specs) => {
        const conversation = document.createElement('div')
        conversation.setAttribute('data-conversation-content', '')
        const composer = document.createElement('div')
        composer.setAttribute('data-composer-seat', '')
        conversation.append(composer)
        const created = specs.map((spec) => {
          const element = document.createElement(spec.button ? 'button' : 'a')
          if (spec.image) element.append(document.createElement('img'))
          ;(spec.inComposer ? composer : conversation).append(element)
          return { element, expected: spec.button && spec.image && !spec.inComposer }
        })
        document.body.append(conversation)
        if (created.length > 0) {
          const openers = conversationOpeners(created[0].element)
          assert.deepEqual(
            openers,
            created.filter((item) => item.expected).map((item) => item.element)
          )
          for (const opener of openers) assert.equal(isHistoryOpener(opener), true)
        }
        assert.deepEqual(conversationOpeners(document.createElement('button')), [])
        conversation.remove()
      }
    ),
    { numRuns: 50 }
  )
})

await test('isHistoryOpener는 대화 기록의 썸네일만 참이고 작성기 첨부와 대화 밖 이미지는 거짓이다', () => {
  const conversation = document.createElement('div')
  conversation.setAttribute('data-conversation-content', '')
  const composer = document.createElement('div')
  composer.setAttribute('data-composer-seat', '')
  const history = document.createElement('button')
  history.append(document.createElement('img'))
  const draft = document.createElement('button')
  draft.append(document.createElement('img'))
  composer.append(draft)
  conversation.append(history, composer)
  document.body.append(conversation)
  assert.equal(isHistoryOpener(history), true)
  assert.equal(isHistoryOpener(draft), false)
  const outside = document.createElement('button')
  outside.append(document.createElement('img'))
  document.body.append(outside)
  assert.equal(isHistoryOpener(outside), false)
  conversation.remove()
  outside.remove()
})

await test('lightboxParts는 본문 직속 모달 대화상자에서만 이미지와 닫기 버튼을 찾는다', () => {
  fc.assert(
    fc.property(
      fc.record({
        role: fc.boolean(),
        modal: fc.boolean(),
        image: fc.boolean(),
        close: fc.boolean(),
        portal: fc.boolean(),
      }),
      (spec) => {
        const dialog = document.createElement('div')
        if (spec.role) dialog.setAttribute('role', 'dialog')
        if (spec.modal) dialog.setAttribute('aria-modal', 'true')
        const stage = document.createElement('div')
        if (spec.image) stage.append(document.createElement('img'))
        if (spec.close) stage.append(document.createElement('button'))
        dialog.append(stage)
        const host = spec.portal ? document.body : document.createElement('div')
        if (!spec.portal) document.body.append(host)
        host.append(dialog)
        const parts = lightboxParts(dialog)
        assert.equal(parts !== undefined, spec.portal && spec.role && spec.modal && spec.image && spec.close)
        if (parts !== undefined) {
          assert.equal(parts.stage, stage)
          assert.equal(parts.image.tagName, 'IMG')
          assert.equal(parts.close.tagName, 'BUTTON')
        }
        dialog.remove()
        if (!spec.portal) host.remove()
      }
    ),
    { numRuns: 30 }
  )
})

await test('로케일 사전의 UI 키는 영어 한국어 중국어가 모두 같고 비어 있지 않다', async () => {
  const read = async (language) =>
    JSON.parse(await readFile(new URL(`../locale/${language}.json`, import.meta.url), 'utf8'))
  const [en, ko, zh] = await Promise.all(['en', 'ko', 'zh'].map(read))
  const keys = Object.keys(en.ui).sort()
  assert.deepEqual(Object.keys(ko.ui).sort(), keys)
  assert.deepEqual(Object.keys(zh.ui).sort(), keys)
  for (const dictionary of [en, ko, zh]) for (const key of keys) assert.ok(dictionary.ui[key].trim().length > 0, key)
})
