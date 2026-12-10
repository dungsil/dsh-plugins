import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { build } from 'tsdown'
import { clientConfig } from '@dungsil/dsh-tsdown'

// 96c80d8 fix(ui): 상황별 모델과 워크트리 설정 아이콘을 구분한다 (#78)
// b55bf50 fix(skills): 설정 메뉴에 DSH 기본 스킬 아이콘을 표시한다 (#105)
// da66780 fix(compat): dsh 0.2.2 프리릴리스 호환성을 수정한다 (#80)
const cwd = fileURLToPath(new URL('..', import.meta.url))
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

async function loadUi(t, source) {
  const directory = await mkdtemp(join(cwd, '.regressions-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const entry = join(directory, 'entry.ts')
  await writeFile(entry, source)
  await build({
    ...clientConfig('dsh-ui-regressions', {
      entry: [entry],
      deps: {
        alwaysBundle: ['@dungsil/dsh-ui'],
        neverBundle: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
      },
    }),
    cwd,
    config: false,
    outDir: join(directory, 'dist'),
    logLevel: 'error',
  })
  const code = await readFile(join(directory, 'dist/entry.js'), 'utf8')
  const modules = {
    react: {},
    'react/jsx-runtime': {
      jsx: (type, props) => ({ type, props }),
      jsxs: (type, props) => ({ type, props }),
    },
    '@deepseek-ai/dsh-client-ui-primitives': {
      Menu: () => null,
      IconChevronDownOutlineRegular: () => null,
    },
  }
  let exports
  runInNewContext(code, {
    window: {
      __ModuleLoader__: {
        load: ({ factory }) => {
          exports = factory((id) => {
            assert.ok(Object.hasOwn(modules, id), `Unexpected runtime dependency: ${id}`)
            return modules[id]
          })
        },
      },
    },
    document: globalThis.document,
    MutationObserver: globalThis.MutationObserver,
  })
  return exports
}

function settingsShell(t) {
  const window = new Window()
  const previous = { document: globalThis.document, MutationObserver: globalThis.MutationObserver }
  globalThis.document = window.document
  globalThis.MutationObserver = window.MutationObserver
  t.after(() => {
    Object.assign(globalThis, previous)
  })
  const container = document.createElement('div')
  container.dataset.shortcutModal = 'settings'
  const nav = document.createElement('nav')
  container.append(nav)
  document.body.append(container)
  const row = (text) => {
    const button = document.createElement('button')
    button.textContent = text
    nav.append(button)
    return button
  }
  return { row }
}

const marked = () => [...document.querySelectorAll('[data-dsh-settings-icon]')]

await test('설정 아이콘은 일치하는 탐색 행만 표시하고 새 행에도 적용하며 해제 시 흔적을 지운다', async (t) => {
  const { row } = settingsShell(t)
  const { installSettingsIcon } = await loadUi(t, "export { installSettingsIcon } from '@dungsil/dsh-ui'")
  const matching = row('Model')
  const other = row('Other')
  const dispose = installSettingsIcon('test-icon', ['Model'], '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
  assert.equal(matching.getAttribute('data-dsh-settings-icon'), 'test-icon')
  assert.equal(other.hasAttribute('data-dsh-settings-icon'), false)
  assert.equal(matching.querySelector('[data-dsh-settings-icon-glyph]'), null)
  const added = row('Model')
  await flush()
  assert.equal(added.getAttribute('data-dsh-settings-icon'), 'test-icon')
  added.remove()
  await flush()
  assert.equal(document.querySelectorAll('style').length, 1)
  dispose()
  assert.deepEqual(marked(), [])
  assert.equal(document.querySelectorAll('style').length, 0)
})

await test('설정 아이콘은 함수 아이콘의 글리프를 앞에 붙이고 해제 시 언마운트와 제거를 호출한다', async (t) => {
  const { row } = settingsShell(t)
  const { installSettingsIcon } = await loadUi(t, "export { installSettingsIcon } from '@dungsil/dsh-ui'")
  const matching = row('Skills')
  const glyphs = []
  const unmounted = []
  const dispose = installSettingsIcon('fn-icon', ['Skills'], (container) => {
    glyphs.push(container)
    container.textContent = 'G'
    return () => unmounted.push(container)
  })
  assert.equal(glyphs.length, 1)
  assert.equal(glyphs[0].previousSibling, null)
  assert.equal(glyphs[0].parentElement, matching)
  assert.equal(matching.getAttribute('data-dsh-settings-icon'), 'fn-icon')
  matching.textContent = 'Other'
  await flush()
  assert.deepEqual(marked(), [])
  assert.equal(unmounted.length, 1)
  dispose()
  assert.equal(unmounted.length, 1)
  assert.equal(glyphs[0].isConnected, false)
})
