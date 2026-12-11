import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import fc from 'fast-check'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// e9a10be와 43e3f01의 회귀: 어떤 스냅숏이든 공통 DiffBlock 하나에 그대로 전달하고
// 변경 이유는 같은 카드 안에서 diff 뒤에 붙인다. 수정 전에는 자체 diff 렌더러와
// 별도 설명 영역을 사용했기 때문에 아래 단언이 실패한다.
await test('임의의 유효한 스냅숏은 하나의 공통 DiffBlock에 그대로 전달되고 설명이 뒤따른다', async () => {
  const require = createRequire(import.meta.url)
  let client
  let View
  const calls = []
  runInNewContext(await readFile(new URL('../dist/client.js', import.meta.url), 'utf8'), {
    window: {
      __ModuleLoader__: {
        load({ factory }) {
          client = factory((name) => {
            if (name === 'react') return { ...React, useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() }
            if (name === '@deepseek-ai/dsh-client-ui-primitives')
              return new Proxy(
                {
                  DiffBlock: (props) => {
                    calls.push(props)
                    return React.createElement('div', { 'data-shared-diff': true }, '공통 diff')
                  },
                },
                { get: (target, key) => target[key] ?? (() => null) }
              )
            return require(name)
          })
        },
      },
    },
  })
  client.apply({
    locale: { getSnapshot: () => ({ active: 'ko' }) },
    slots: {
      inject: (_name, register) => register(),
      register: (_selector, component) => {
        View = component
      },
    },
    effect() {},
  })
  const snapshot = fc
    .tuple(
      fc.string().map((path) => `p${path.replace(/[\r\n\0]/gu, '')}`),
      fc.string().map((old) => `o${old}`),
      fc.string().map((next) => `n${next}`),
      fc.string().map((note) => `n${note}`)
    )
    .map(([path, old_text, new_text, note]) => ({ path, old_text, new_text, note }))
  fc.assert(
    fc.property(snapshot, (meta) => {
      calls.length = 0
      const html = renderToStaticMarkup(React.createElement(View, { phase: 'result', block: { meta, isError: false } }))
      assert.equal(calls.length, 1, '설명 카드마다 공통 DiffBlock을 정확히 한 번 렌더링한다')
      // VM 컨텍스트에서 만든 객체는 프로토타입이 달라 필드별로 비교한다.
      assert.equal(calls[0].diffs.length, 1)
      assert.equal(calls[0].diffs[0].path, meta.path)
      assert.equal(calls[0].diffs[0].oldText, meta.old_text)
      assert.equal(calls[0].diffs[0].newText, meta.new_text)
      assert.equal(calls[0].maxLines, 6)
      // 설명은 접기 영역 밖 figcaption에 같은 텍스트로 남는다(React 이스케이프 동일).
      const annotation = renderToStaticMarkup(
        React.createElement('p', { className: 'dsh-annotated-diff-text' }, meta.note)
      )
      assert.ok(html.includes(annotation))
      assert.ok(html.indexOf('공통 diff</div>') < html.indexOf('dsh-annotated-diff-note'))
    }),
    { numRuns: 100 }
  )
})
