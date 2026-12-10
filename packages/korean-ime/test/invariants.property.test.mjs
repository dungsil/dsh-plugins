import assert from 'node:assert/strict'
import test from 'node:test'

import fc from 'fast-check'

import { installIMEEnter } from '../src/ime-enter.ts'

/**
 * IME 상태 기계가 실제로 만지는 DOM 표면만 흉내 낸다.
 * document/window/Element/HTMLElement/KeyboardEvent를 전역으로 심고, 타이머와 시계를 직접 굴린다.
 */
const setupDom = () => {
  const handlers = new Map()
  const timers = new Map()
  const dispatched = []
  let nextTimer = 1
  let now = 0
  const originalNow = Date.now
  Date.now = () => now

  class Element {}
  class HTMLElement extends Element {
    constructor(composer) {
      super()
      this.composer = composer
      this.isConnected = true
      this.isContentEditable = true
      this.dispatched = []
    }
    closest() {
      return this.composer ? this : null
    }
    contains(other) {
      return other === this
    }
    dispatchEvent(event) {
      this.dispatched.push(event)
      dispatched.push(event)
      for (const handler of handlers.get(event.type) ?? []) handler(event)
      return true
    }
  }
  class KeyboardEvent {
    constructor(type, init) {
      Object.assign(this, init)
      this.type = type
      this.target = null
    }
    getModifierState() {
      return false
    }
  }

  const root = new HTMLElement(true)
  const document = {
    activeElement: root,
    addEventListener(type, listener) {
      handlers.set(type, [...(handlers.get(type) ?? []), listener])
    },
    removeEventListener(type, listener) {
      handlers.set(
        type,
        (handlers.get(type) ?? []).filter((item) => item !== listener)
      )
    },
  }
  const window = {
    clearTimeout(id) {
      timers.delete(id)
    },
    setTimeout(callback, ms) {
      const id = nextTimer
      nextTimer += 1
      timers.set(id, { at: now + ms, callback })
      return id
    },
  }
  globalThis.Element = Element
  globalThis.HTMLElement = HTMLElement
  globalThis.KeyboardEvent = KeyboardEvent
  globalThis.document = document
  globalThis.window = window

  const fire = (type, event = {}) => {
    event.target = root
    event.type = type
    event.getModifierState ??= () => false
    for (const handler of handlers.get(type) ?? []) handler(event)
    return event
  }
  const runTimers = () => {
    let guard = 1000
    while (timers.size > 0 && guard > 0) {
      guard -= 1
      const [id, timer] = [...timers.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      timers.delete(id)
      now = Math.max(now, timer.at)
      timer.callback()
    }
    assert.ok(guard > 0, '타이머가 스스로를 무한히 다시 걸었다')
  }
  const advance = (ms) => {
    now += ms
  }
  const restore = () => {
    Date.now = originalNow
    for (const key of ['Element', 'HTMLElement', 'KeyboardEvent', 'document', 'window']) delete globalThis[key]
  }
  return { advance, dispatched, fire, restore, root, runTimers }
}

const install = () => {
  let cleanup
  installIMEEnter({ effect: (callback) => (cleanup = callback()) })
  return () => cleanup?.()
}

const enter = (dom, overrides = {}) =>
  dom.fire('keydown', {
    altKey: false,
    code: 'Enter',
    ctrlKey: false,
    isComposing: false,
    key: 'Enter',
    keyCode: 13,
    metaKey: false,
    repeat: false,
    shiftKey: false,
    ...overrides,
  })

const enterUp = (dom, overrides = {}) =>
  dom.fire('keyup', {
    altKey: false,
    code: 'Enter',
    ctrlKey: false,
    key: 'Enter',
    keyCode: 13,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  })

await test('조합 중 Enter는 조합이 끝난 뒤 합성 Enter를 한 번 보낸다', () => {
  const dom = setupDom()
  try {
    install()
    dom.fire('compositionstart')
    dom.advance(5)
    enter(dom, { isComposing: true })
    dom.fire('compositionend')
    assert.equal(dom.dispatched.length, 0, '원본 이벤트 처리 중에는 보내지 않는다')
    dom.runTimers()
    assert.equal(dom.dispatched.length, 1)
    assert.equal(dom.dispatched[0].type, 'keydown')
    assert.equal(dom.dispatched[0].isComposing, false)
    dom.runTimers()
    assert.equal(dom.dispatched.length, 1, '같은 조합에서 두 번 보내지 않는다')
  } finally {
    dom.restore()
  }
})

await test('조합이 없었던 Enter와 Shift+Enter는 보내지 않는다', () => {
  const dom = setupDom()
  try {
    install()
    enter(dom)
    dom.runTimers()
    dom.fire('compositionstart')
    enter(dom, { isComposing: true, shiftKey: true })
    dom.fire('compositionend')
    dom.runTimers()
    assert.equal(dom.dispatched.length, 0)
  } finally {
    dom.restore()
  }
})

await test('해제하면 대기 중인 전송을 취소하고 다시 걸지 않는다', () => {
  const dom = setupDom()
  try {
    const dispose = install()
    dom.fire('compositionstart')
    enter(dom, { isComposing: true })
    dom.fire('compositionend')
    dispose()
    dom.runTimers()
    assert.equal(dom.dispatched.length, 0)
    enter(dom)
    dom.runTimers()
    assert.equal(dom.dispatched.length, 0)
  } finally {
    dom.restore()
  }
})

const operations = fc.array(
  fc.oneof(
    fc.constant({ kind: 'start' }),
    fc.constant({ kind: 'end' }),
    fc.record({ kind: fc.constant('down'), composing: fc.boolean(), shift: fc.boolean() }),
    fc.record({ kind: fc.constant('up'), shift: fc.boolean() }),
    fc.constant({ kind: 'other' }),
    fc.integer({ min: 0, max: 500 })
  ),
  { maxLength: 30 }
)

await test('임의의 입력 순서에서도 던지지 않고 조합 종료마다 최대 한 번만 보낸다', () => {
  fc.assert(
    fc.property(operations, (sequence) => {
      const dom = setupDom()
      try {
        install()
        let ends = 0
        for (const operation of sequence) {
          if (typeof operation === 'number') {
            dom.advance(operation)
          } else if (operation.kind === 'start') {
            dom.fire('compositionstart')
          } else if (operation.kind === 'end') {
            ends += 1
            dom.fire('compositionend')
          } else if (operation.kind === 'down') {
            enter(dom, { isComposing: operation.composing, shiftKey: operation.shift })
          } else if (operation.kind === 'up') {
            enterUp(dom, { shiftKey: operation.shift })
          } else {
            dom.fire('keydown', { key: 'a', code: 'KeyA', keyCode: 65 })
          }
          dom.runTimers()
          assert.ok(dom.dispatched.length <= ends)
          for (const event of dom.dispatched) assert.equal(event.isComposing, false)
        }
      } finally {
        dom.restore()
      }
    }),
    { numRuns: 150 }
  )
})
