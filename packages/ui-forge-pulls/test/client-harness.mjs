import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

const bundle = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8')

export function mount(language = 'en') {
  const hooks = [],
    effects = [],
    calls = [],
    registrations = new Map(),
    slotOptions = new Map(),
    cleanups = []
  const opens = []
  const listeners = new Map()
  const page = {
    createElement: () => ({
      style: {},
      remove() {
        this.removed = true
      },
    }),
  }
  let cursor = 0,
    plugin,
    mounted = 'session',
    listener
  class Element {
    closest() {
      return this
    }
    getAttribute() {
      return this.href
    }
    hasAttribute() {
      return false
    }
  }
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      return [
        hooks[index],
        (value) => {
          hooks[index] = typeof value === 'function' ? value(hooks[index]) : value
        },
      ]
    },
    useRef(initial) {
      return react.useState({ current: initial })[0]
    },
    useMemo: (compute) => compute(),
    useCallback: (compute) => compute,
    useId: () => 'requests',
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useEffect(effect, deps) {
      const index = cursor++
      const previous = hooks[index]
      if (!previous || deps.some((value, i) => value !== previous.deps[i])) {
        effects.push(() => {
          previous?.cleanup?.()
          hooks[index] = { deps, cleanup: effect() }
        })
      }
    },
  }
  const jsx = (type, props) => ({ type, props })
  runInNewContext(bundle, {
    AbortController,
    AbortSignal,
    URL,
    Element,
    document: page,
    window: {
      addEventListener: (name, listener) => listeners.set(name, listener),
      removeEventListener: (name, listener) => {
        if (listeners.get(name) === listener) listeners.delete(name)
      },
      __ModuleLoader__: {
        load({ factory }) {
          plugin = factory((id) => {
            if (id === 'react') return react
            if (id === 'react/jsx-runtime') return { jsx, jsxs: jsx }
            if (id === 'react-dom') return { createPortal: (children) => children }
            if (id === '@deepseek-ai/dsh-client-ui-primitives')
              return {
                IconBranchOutlineRegular: 'branch',
              }
            throw new Error(`Unexpected dependency: ${id}`)
          })
        },
      },
    },
  })
  const ctx = {
    get: () => ({
      rpc: {
        call: (_channel, method, payload, signal) =>
          new Promise((resolve, reject) => {
            calls.push({ method, payload, signal, resolve, reject })
          }),
      },
    }),
    locale: { getSnapshot: () => ({ active: language }), subscribe: () => () => {} },
    slots: {
      inject: (_slot, setup) => setup(),
      register: (options, body) => {
        registrations.set(`${options.name}:${options.id ?? options.key}`, body)
        slotOptions.set(`${options.name}:${options.id ?? options.key}`, options)
      },
    },
    sidebarRight: {
      mounted: { getSnapshot: () => mounted, subscribe: () => () => {} },
      openTab: (kind, options) => opens.push({ kind, options }),
    },
    sidebarRightTabs: { register: () => () => {} },
    effect: (effect, label) => {
      if (!label) cleanups.push(effect())
    },
  }
  assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject', 'name'])
  assert.equal(plugin.name, 'dungsil-forge-pulls')
  assert.ok(!plugin.inject.includes('sessions'))
  plugin.apply(ctx)
  assert.equal(registrations.has('conversation.input.dock:dungsil-forge-pulls'), false)
  // The official Forge panel owns Session list request glyphs.
  assert.equal(registrations.has('sidebar.workspaces.session.row.action:dungsil-forge-pulls-status'), false)
  const tab = {
    visible: true,
    signal: new AbortController().signal,
    navigation: { revision: 1, params: { requestUrl: 'https://github.com/team/repo/pull/42#discussion' } },
    actions: { bindCommands: () => () => {} },
  }
  const render = () => {
    cursor = 0
    const tree = registrations.get('sidebar.right.pane.tab:dungsil-forge-pulls')({
      sessionId: 'session',
      useTabInfo: () => ({ tab }),
      useSession: () => false,
    })
    for (const effect of effects.splice(0)) effect()
    return tree
  }
  const dispose = () => {
    for (const hook of hooks) hook?.cleanup?.()
    for (const cleanup of cleanups) if (typeof cleanup === 'function') cleanup()
  }
  const renderLinks = () => {
    cursor = 0
    const tree = registrations.get('conversation.input.dock:dungsil-forge-pulls-links')({ sessionId: 'session' })
    tree.props.ref.current = {
      closest: () => ({
        getAttribute: () => 'session',
        contains: () => true,
        addEventListener: (_name, callback) => {
          listener = callback
        },
        removeEventListener: () => {
          listener = undefined
        },
      }),
    }
    for (const effect of effects.splice(0)) effect()
  }
  const click = (href) => {
    const target = new Element()
    target.href = href
    const event = {
      target,
      button: 0,
      preventDefault() {
        this.defaultPrevented = true
      },
      stopPropagation() {
        this.stopped = true
      },
    }
    listener(event)
    return event
  }
  return {
    calls,
    tab,
    render,
    dispose,
    renderLinks,
    focus: () => listeners.get('focus')?.(),
    click,
    opens,
    slotOptions,
    setMounted: (value) => {
      mounted = value
    },
  }
}

export const settle = () => new Promise((resolve) => setImmediate(resolve))
export const request = (number) => ({
  provider: 'github',
  repository: 'github.com/team/repo',
  branch: 'feature',
  checkoutBranch: 'feature',
  request: {
    number,
    title: `Request ${number}`,
    url: `https://github.com/team/repo/pull/${number}`,
    source: 'feature',
    target: 'main',
    state: 'open',
    headSha: 'a'.repeat(40),
    body: '',
    comments: [],
    reviews: [],
    changes: { complete: true, files: [{ path: 'a.ts' }], diff: '+hello' },
  },
})

export function texts(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(texts).join(' ')
  return texts(node?.props?.children ?? '')
}
export function links(node) {
  if (Array.isArray(node)) return node.flatMap(links)
  if (!node?.props) return []
  return [...(node.type === 'a' ? [node.props] : []), ...links(node.props.children)]
}

export function findByClass(node, className) {
  if (Array.isArray(node)) return node.flatMap((child) => findByClass(child, className))
  if (!node?.props) return []
  return [...(node.props.className === className ? [node.props] : []), ...findByClass(node.props.children, className)]
}

export function findByType(node, type) {
  if (Array.isArray(node)) return node.flatMap((child) => findByType(child, type))
  if (!node?.props) return []
  return [...(node.type === type ? [node.props] : []), ...findByType(node.props.children, type)]
}

export async function openReview(fixture, fields = {}) {
  const view = request(42)
  Object.assign(view.request, fields)
  fixture.render()
  fixture.calls[0].resolve({ ok: true, value: view })
  await settle()
  fixture.calls[1].resolve({ ok: true, value: view })
  await settle()
  findByClass(fixture.render(), 'dsh-forge-pulls-tabs')[0].children.props.onChange('conversation')
  return view
}

export const submitReview = (tree) => {
  let prevented = false
  findByType(tree, 'form')[0].onSubmit({
    preventDefault() {
      prevented = true
    },
  })
  assert.equal(prevented, true)
}
