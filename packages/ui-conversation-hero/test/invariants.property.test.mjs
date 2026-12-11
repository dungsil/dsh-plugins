import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import fc from 'fast-check'

async function load() {
  const content = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8')
  let module
  const createElement = (type, props, ...children) => ({ type, props, children })
  runInNewContext(content, {
    window: {
      __ModuleLoader__: {
        load(entry) {
          module = entry.factory((name) => {
            if (name !== 'react') throw new Error('Unexpected client module')
            return { createElement }
          })
        },
      },
    },
  })
  let Frame
  module.apply({
    slots: {
      inject(_name, mount) {
        mount()
      },
      register(_entry, component) {
        Frame = component
        return () => {}
      },
    },
  })
  return Frame
}

await test('새 대화 표시와 카드 너비 제한은 hero 값에만 따르고 자식 요소는 그대로 전달한다', async () => {
  const Frame = await load()
  fc.assert(
    fc.property(fc.boolean(), fc.anything(), (hero, child) => {
      const rendered = Frame({ hero, children: child })
      assert.equal(rendered.type, 'div')
      assert.equal(rendered.props.style.display, 'contents')
      assert.deepEqual(rendered.children, [child])
      assert.equal('--dsh-composer-card-max-width' in rendered.props.style, hero)
      if (hero) assert.equal(rendered.props.style['--dsh-composer-card-max-width'], '752px')
      assert.equal(rendered.props['data-dungsil-conversation-hero-frame'], hero ? '' : undefined)
    }),
    { numRuns: 50 }
  )
})
