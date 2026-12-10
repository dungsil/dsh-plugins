import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots'
import { Window } from 'happy-dom'
import * as React from 'react'
import fc from 'fast-check'

const window = new Window()
const dom = {
  window,
  document: window.document,
  MutationObserver: window.MutationObserver,
  NodeFilter: window.NodeFilter,
  HTMLElement: window.HTMLElement,
}
Object.assign(globalThis, dom, { IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = await import('react-dom/client')
const { act } = React

const dictionaries = {
  en: { 'message.turnUsage.count': '{count} tok' },
  ko: { 'message.turnUsage.count': '{count}토큰' },
}
const translate =
  (language) =>
  (key, params = {}) => {
    const template =
      { 'number.thousand': '{value}K', 'number.million': '{value}M', 'number.groupSeparator': ',' }[key] ??
      dictionaries[language][key]
    return template.replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
  }

// DSH 0.2.2-rc.3처럼 축약 표기는 t를 거치며 정확한 값을 잃는다.
function formatTokens(value, t) {
  const scaled = (candidate) =>
    candidate >= 100 ? String(Math.round(candidate)) : String(Math.round(candidate * 10) / 10)
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return t('number.thousand', { value: scaled(value / 1_000) })
  return t('number.million', { value: scaled(value / 1_000_000) })
}
function formatExactTokens(value, t) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, t('number.groupSeparator'))
}

function NativeUsagePill({ t, useProjection }) {
  const usage = useProjection('tokenUsage')
  const total = usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens
  return React.createElement(
    'span',
    { 'data-composer-stat': 'usage' },
    React.createElement('b', null, t('message.turnUsage.count', { count: formatTokens(total, t) })),
    React.createElement('i', null, t('message.turnUsage.count', { count: formatExactTokens(total, t) }))
  )
}

let plugin
{
  const require = createRequire(import.meta.url)
  runInNewContext(await readFile(new URL('../dist/client.js', import.meta.url), 'utf8'), {
    ...dom,
    window: { ...dom, __ModuleLoader__: { load: ({ factory }) => (plugin = factory(require)) } },
  })
}

function setup(language) {
  const core = new SlotCore()
  const disposeRoot = core.register(
    {
      name: 'root',
      children: {
        'conversation.composer.dock': { kind: 'list', scope: 'session' },
        'conversation.chat.node': { kind: 'keyed', scope: 'session' },
      },
    },
    () => null
  )
  core.register({ name: 'conversation.composer.dock', id: 'usage', order: 1 }, NativeUsagePill)
  const snapshot = { active: language, revision: 0 }
  const disposers = []
  const ctx = {
    slots: {
      inject: (_slot, run) => disposers.push(run()),
      entries: (slot) => core.entries(slot),
      subscribe: (slot, fn) => core.subscribe(slot, fn),
      register: (options, component) => core.register(options, component),
    },
    locale: { getSnapshot: () => snapshot, subscribe: () => () => {} },
    effect: () => {},
  }
  plugin.apply(ctx)
  return {
    core,
    dispose() {
      for (const dispose of disposers.reverse()) dispose()
      disposeRoot()
    },
  }
}

const usage = (parts) => ({
  uncachedInputTokens: parts[0],
  cacheReadTokens: parts[1],
  cacheWriteTokens: parts[2],
  outputTokens: parts[3],
})
const tokenParts = fc.tuple(
  fc.nat({ max: 1_000_000_000 }),
  fc.nat({ max: 1_000_000_000 }),
  fc.nat({ max: 1_000_000_000 }),
  fc.nat({ max: 1_000_000_000 })
)

await test('임의의 토큰 합계에 대해 축약 표기와 정확 표기 모두 정확한 값을 잃지 않는다', async () => {
  for (const language of ['en', 'ko']) {
    const container = document.createElement('div')
    const root = createRoot(container)
    const slots = setup(language)
    const wrapped = slots.core
      .entriesOfSlot('conversation.composer.dock')
      .find((entry) => entry.options.id === 'usage').component
    await fc.assert(
      fc.asyncProperty(tokenParts, async (parts) => {
        const value = usage(parts)
        const total = parts.reduce((sum, part) => sum + part, 0)
        await act(() =>
          root.render(React.createElement(wrapped, { t: translate(language), useProjection: () => value }))
        )
        const text = container.textContent
        assert.doesNotMatch(text, /NaN|undefined|Infinity/u)
        // 정확한 값은 항상 en 그룹 구분 표기로 남는다.
        assert.ok(text.includes(new Intl.NumberFormat('en').format(total)), text)
        for (const group of text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [])
          assert.equal(Number.isFinite(Number(group.replaceAll(',', ''))), true, group)
      }),
      { numRuns: 60 }
    )
    await act(() => root.unmount())
    slots.dispose()
  }
  await window.happyDOM.close()
})

await test('모든 로케일 메타데이터는 같은 키와 비어 있지 않은 번역을 제공한다', async () => {
  const directory = new URL('../locale/', import.meta.url)
  const resources = await Promise.all(
    (await readdir(directory))
      .filter((file) => file.endsWith('.json'))
      .map(async (file) => JSON.parse(await readFile(new URL(file, directory), 'utf8')))
  )
  const keys = Object.keys(resources[0].meta).sort()
  fc.assert(
    fc.property(fc.constantFrom(...resources), (resource) => {
      assert.deepEqual(Object.keys(resource.meta).sort(), keys)
      for (const value of Object.values(resource.meta)) assert.ok(value.trim())
    }),
    { numRuns: 50 }
  )
})
