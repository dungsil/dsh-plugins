import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInNewContext, runInThisContext } from 'node:vm'
import { setupBrowser } from '../dist/index.js'

const { SlotCore } = await loadSlotsRuntime()

// alpha.4부터 패키지 루트는 `apply`만 내보내고 SlotCore는 브라우저 번들(`/client`)에만 있다.
async function loadSlotsRuntime() {
  const root = await import('@deepseek-ai/dsh-client-ui-slots')
  if (typeof root.SlotCore === 'function') return root
  const require = createRequire(import.meta.url)
  const source = await readFile(require.resolve('@deepseek-ai/dsh-client-ui-slots/client'), 'utf8')
  let exports
  const window = { __ModuleLoader__: { load: ({ factory }) => (exports = factory(require)) } }
  runInThisContext(`(function (window) {\n${source}\n})`)(window)
  return exports
}

async function fixture(t, install = async () => '/user-cache/agent-browser') {
  let installations = 0
  let tool
  const routes = new Map()
  const effects = [],
    listeners = new Map(),
    sessions = new Map(),
    sockets = []
  let mode = 'danger-full-access'
  let streamAvailable = true
  class Stream extends EventTarget {
    static OPEN = 1
    readyState = 1
    constructor(url) {
      super()
      this.port = Number(new URL(url).port)
      sockets.push(this)
      queueMicrotask(() => this.dispatchEvent(new Event('open')))
    }
    frame(data) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'frame', data }) }))
    }
    send(data) {
      const input = JSON.parse(data)
      const state = [...sessions.values()].find((state) => state.port === this.port)
      // Like Chrome's key event endpoint, reject a whole paste as one key.
      if (input.text?.length >= 4) return
      if (input.type === 'input_keyboard' && input.text) state.text = (state.text ?? '') + input.text
    }
    close() {
      this.readyState = 3
      queueMicrotask(() => this.dispatchEvent(new Event('close')))
    }
  }
  const originalWebSocket = globalThis.WebSocket
  globalThis.WebSocket = Stream
  t.after(() => {
    globalThis.WebSocket = originalWebSocket
  })
  await setupBrowser(
    {
      effect: (effect) => effects.push(effect()),
      on: (event, handler) => listeners.set(event, handler),
      logger: { warn: () => {} },
      tools: {
        register: (value) => {
          tool = value
        },
      },
      connection: {
        fetch: {
          register: (value) => {
            routes.set(value.path, value)
            return () => {}
          },
        },
      },
      sandboxPolicy: { resolve: () => ({ mode }) },
      sessionController: { resolveAgent: async (id) => ({ agent: { session: { id } } }) },
      subprocess: {
        resolveExecutable: async () => {
          throw new Error('No executable on PATH')
        },
        spawn(spec) {
          assert.equal(spec.argv[0], '/user-cache/agent-browser')
          const id = spec.argv[spec.argv.indexOf('--session') + 1]
          const args = spec.argv.slice(spec.argv.indexOf('--json') + 1)
          let state = sessions.get(id)
          if (!state) {
            state = { port: 10000 + sessions.size, url: 'about:blank' }
            sessions.set(id, state)
          }
          let data, error
          if (args[0] === 'open') {
            state.url = args[1]
            data = { url: state.url }
          } else if (args[0] === 'stream') {
            if (streamAvailable) data = { enabled: true, port: state.port }
            else error = 'Stream unavailable'
          } else if (args[0] === 'get') data = args[1] === 'text' ? { text: state.text } : { url: state.url }
          else if (args[0] === 'click') error = 'Element was not found'
          else if (args[0] === 'close') {
            sessions.delete(id)
            data = { closed: true }
          } else data = { snapshot: 'button Submit [ref=e1]' }
          const done =
            args[0] === 'wait'
              ? new Promise((_, reject) =>
                  spec.signal.addEventListener('abort', () => reject(spec.signal.reason), { once: true })
                )
              : Promise.resolve({ exitCode: error ? 1 : 0 })
          return {
            done,
            terminate() {},
            waitForExit: async () => {},
            collected: {
              stdout: { readFrom: () => ({ text: JSON.stringify({ success: !error, data, error }), lossy: false }) },
            },
          }
        },
      },
    },
    async (signal) => {
      installations++
      return install(signal)
    }
  )
  t.after(async () => {
    for (const dispose of effects.reverse()) await dispose?.()
  })
  return {
    get installations() {
      return installations
    },
    tool,
    sessions,
    sockets,
    listeners,
    setMode(value) {
      mode = value
    },
    setStreamAvailable(value) {
      streamAvailable = value
    },
    execute: (sessionId, command, args = [], signal) =>
      tool.execute({ command, args }, { agent: { session: { id: sessionId } }, signal }),
    async control(sessionId, tabId, action, value) {
      return routes.get('/api/dungsil-agent-browser/control').fetch(
        new Request('http://localhost/api/dungsil-agent-browser/control', {
          method: 'POST',
          body: JSON.stringify({
            type: 'client-request',
            rpcId: 'test-control',
            method: 'dungsil-agent-browser/control',
            payload: { sessionId, tabId, action, value },
          }),
        })
      )
    },
    async view(sessionId, sequence, tabId) {
      const response = await routes.get('/api/dungsil-agent-browser/view').fetch(
        new Request('http://localhost/api/dungsil-agent-browser/view', {
          method: 'POST',
          body: JSON.stringify({
            type: 'client-request',
            rpcId: 'test',
            method: 'dungsil-agent-browser/view',
            payload: { sessionId, sequence, tabId },
          }),
        })
      )
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      return (await response.json()).result.value
    },
  }
}

await test('자동 설치 안내와 오류 문구는 모든 로케일에서 같은 키를 제공한다', async () => {
  const directory = new URL('../locale/', import.meta.url)
  const files = (await readdir(directory)).filter((file) => file.endsWith('.json')).sort()
  assert.deepEqual(files, [
    'de.json',
    'en.json',
    'es.json',
    'fr.json',
    'ja.json',
    'ko.json',
    'pt.json',
    'ru.json',
    'zh.json',
  ])
  const locales = Object.fromEntries(
    await Promise.all(
      files.map(async (file) => [
        file.slice(0, -'.json'.length),
        JSON.parse(await readFile(new URL(file, directory), 'utf8')),
      ])
    )
  )
  for (const locale of Object.values(locales)) {
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(locales.en).sort())
    assert.deepEqual(Object.keys(locale.meta).sort(), ['description', 'title'])
    assert.ok(locale.permission.includes('agent-browser'))
    assert.ok(locale.unavailable.includes('agent-browser'))
    assert.ok(locale.meta.description.includes('agent-browser'))
  }
  assert.match(locales.en.permission, /first use/)
  assert.match(locales.ko.permission, /처음 사용할 때/)
  assert.match(locales.zh.permission, /首次使用/)
  const { market } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const languages = files.map((file) => file.slice(0, -'.json'.length))
  assert.deepEqual(Object.keys(market.title).sort(), languages)
  assert.deepEqual(Object.keys(market.description).sort(), languages)
  for (const [language, locale] of Object.entries(locales)) {
    assert.equal(market.title[language], locale.meta.title)
    assert.equal(market.description[language], locale.meta.description)
  }
})

await test('첫 실행 전에만 설치하고 권한이 부족하거나 종료만 요청하면 설치하지 않는다', async (t) => {
  const f = await fixture(t)
  assert.equal(f.installations, 0)
  await f.execute('a', 'close')
  f.setMode('workspace-write')
  await assert.rejects(f.execute('a', 'open', ['about:blank']), /danger-full-access/)
  assert.equal(f.installations, 0)
  f.setMode('danger-full-access')
  await f.execute('a', 'open', ['about:blank'])
  await f.execute('b', 'open', ['about:blank'])
  assert.equal(f.installations, 1)
})

await test('설치에 실패하면 브라우저를 실행하지 않고 다음 호출에서 다시 설치한다', async (t) => {
  let attempts = 0
  const f = await fixture(t, async () => {
    if (++attempts === 1) throw new Error('Download failed')
    return '/user-cache/agent-browser'
  })
  await assert.rejects(f.execute('a', 'open', ['about:blank']), /Download failed/)
  assert.equal(f.sessions.size, 0)
  await f.execute('a', 'open', ['about:blank'])
  assert.equal(f.installations, 2)
})

await test('설치 도중 권한이 축소되면 완료되어도 브라우저를 실행하지 않는다', async (t) => {
  let finish
  const f = await fixture(
    t,
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const pending = f.execute('a', 'open', ['about:blank'])
  f.setMode('read-only')
  finish('/user-cache/agent-browser')
  await assert.rejects(pending, /danger-full-access/)
  assert.equal(f.sessions.size, 0)
})

await test('전역 설치 없이 대화별 브라우저와 화면을 분리하고 변경된 프레임만 전달한다', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.view('a')).status, 'idle')
  assert.equal(f.sessions.size, 0)
  await f.execute('a', 'open', ['https://one.example/'])
  await f.execute('b', 'open', ['https://two.example/'])
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['url'])).output), { url: 'https://one.example/' })
  assert.deepEqual(JSON.parse((await f.execute('b', 'get', ['url'])).output), { url: 'https://two.example/' })
  f.sockets[0].frame('YWJj')
  f.sockets[1].frame('ZGVm')
  const a = await f.view('a'),
    b = await f.view('b')
  assert.equal(a.image, 'YWJj')
  assert.equal(b.image, 'ZGVm')
  assert.equal((await f.view('a', a.sequence)).image, undefined)
  assert.equal(a.status, 'live')
  assert.ok(!JSON.stringify(a).includes('10000'))
  f.sockets[0].dispatchEvent(
    new MessageEvent('message', { data: JSON.stringify({ type: 'command', params: { password: 'private' } }) })
  )
  assert.deepEqual(await f.view('a'), a)
  await f.execute('a', 'close')
  assert.equal((await f.view('a')).image, undefined)
  assert.equal((await f.view('b')).image, 'ZGVm')
  await f.execute('a', 'open', ['https://new.example/'])
  f.sockets.at(-1).frame('bmV3')
  assert.equal((await f.view('a', a.sequence)).image, 'bmV3')
})

await test('브라우저 식별자와 연결을 바꾸는 인자 및 샌드박스 우회를 거부한다', async (t) => {
  const f = await fixture(t)
  for (const args of [
    ['--session', 'other'],
    ['--cdp=9222'],
    ['--config', '/tmp/other.json'],
    ['--namespace', 'other'],
    ['--all'],
    ['-p', 'kernel'],
  ]) {
    await assert.rejects(f.execute('a', 'open', args), /Unsupported browser arguments/)
  }
  await assert.rejects(f.execute('a', 'batch', ['close']), /command/)
  for (const mode of ['read-only', 'workspace-write']) {
    f.setMode(mode)
    await assert.rejects(f.execute('a', 'open', ['https://example.com']), /danger-full-access/)
  }
  assert.equal(f.sessions.size, 0)
})

await test('실패를 도구에 반환하고 스트림 연결이 끊기면 다음 명령에서 재연결한다', async (t) => {
  const f = await fixture(t)
  await f.execute('a', 'open', ['https://example.com'])
  f.sockets[0].frame('YWJj')
  await assert.rejects(f.execute('a', 'click', ['@missing']), /Element was not found/)
  assert.equal((await f.view('a')).image, 'YWJj')
  assert.equal((await f.view('a')).error, 'command_failed')
  await f.execute('a', 'snapshot', ['-i'])
  assert.equal((await f.view('a')).status, 'live')
  assert.equal((await f.view('a')).error, undefined)
  f.sockets[0].close()
  await new Promise(setImmediate)
  assert.equal((await f.view('a')).error, 'stream_failed')
  await f.execute('a', 'snapshot', ['-i'])
  f.sockets.at(-1).frame('YWJj')
  assert.equal((await f.view('a')).status, 'live')
})

await test('취소와 권한 축소는 진행 중인 명령과 소유한 브라우저를 종료한다', async (t) => {
  const f = await fixture(t)
  await f.execute('a', 'open', ['https://example.com'])
  const controller = new AbortController()
  const pending = f.execute('a', 'wait', ['--text', 'never'], controller.signal)
  const rejected = assert.rejects(pending)
  await new Promise(setImmediate)
  await assert.rejects(f.execute('a', 'snapshot', ['-i']), /Another browser command/)
  controller.abort()
  await rejected
  assert.equal(f.sessions.size, 0)
  assert.equal((await f.view('a')).status, 'closed')
  await f.execute('a', 'open', ['https://example.com'])
  f.setMode('workspace-write')
  f.listeners.get('session/event')({ id: 'a' }, { type: 'sandbox/mode' })
  await new Promise(setImmediate)
  assert.equal(f.sessions.size, 0)
  assert.equal((await f.view('a')).image, undefined)
})

await test('화면 연결 실패를 이미 성공한 브라우저 명령의 실패로 반환하지 않는다', async (t) => {
  const f = await fixture(t)
  f.setStreamAvailable(false)
  const output = JSON.parse((await f.execute('a', 'open', ['https://one.example/'])).output)
  assert.deepEqual(output.result, { url: 'https://one.example/' })
  assert.match(output.warning, /Command completed.*Do not repeat/)
  assert.equal((await f.view('a')).error, 'stream_failed')
  f.setStreamAvailable(true)
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['url'])).output), { url: 'https://one.example/' })
  f.sockets.at(-1).frame('YWJj')
  assert.equal((await f.view('a')).status, 'live')
})

await test('별도 화면 없이 기존 브라우저 본문을 유지하고 해제하면 원래 제공자를 복원한다', async (t) => {
  const core = new SlotCore()
  const slot = 'sidebar.right.pane.tab'
  const browser = '@deepseek-ai/dsh-client-ui-sidebar-browser'
  core.register({ name: 'root', children: { [slot]: { kind: 'keyed', scope: 'session' } } }, () => null)
  const effects = []
  t.after(() => effects.reverse().forEach((dispose) => dispose?.()))
  let client
  const require = createRequire(import.meta.url)
  runInNewContext(await readFile(new URL('../dist/client.js', import.meta.url), 'utf8'), {
    window: {
      __ModuleLoader__: {
        load: ({ factory }) => {
          client = factory((id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : require(id)))
        },
      },
    },
    document: { createElement: () => ({ remove() {} }), head: { append() {} } },
  })
  client.apply({
    get: () => ({}),
    effect: (effect) => effects.push(effect()),
    slots: {
      inject: (_, setup) => effects.push(setup()),
      entries: (key) => core.entries(key),
      subscribe: (key, listener) => core.subscribe(key, listener),
      register: (options, component) => core.register(options, component),
    },
  })
  assert.deepEqual(core.entriesOfSlot(slot), [])
  const Native = () => null
  const mountNative = () => core.register({ name: slot, key: browser }, Native)
  let removeNative = mountNative()
  await new Promise(setImmediate)
  assert.deepEqual(
    core.entriesOfSlot(slot).map((entry) => entry.options.key),
    [browser]
  )
  assert.equal(core.entriesOfSlot(slot)[0].component, Native)
  assert.equal(typeof core.entriesOfSlot(slot)[0].inject, 'function')
  removeNative()
  await new Promise(setImmediate)
  assert.deepEqual(core.entriesOfSlot(slot), [])
  removeNative = mountNative()
  await new Promise(setImmediate)
  for (const dispose of effects.splice(0).reverse()) dispose?.()
  assert.deepEqual(
    core.entriesOfSlot(slot).map((entry) => entry.options.key),
    [browser]
  )
  assert.equal(core.entriesOfSlot(slot)[0].component, Native)
  removeNative()
})

await test('공유 페이지의 접근성 문구는 지역별 로케일을 선택하고 지원하지 않는 언어는 영어로 표시한다', async () => {
  const require = createRequire(import.meta.url)
  const source = await readFile(new URL('../dist/client.js', import.meta.url), 'utf8')
  for (const language of [
    'en',
    'ko-KR',
    'zh-CN',
    'ja-JP',
    'es-ES',
    'fr-FR',
    'de-DE',
    'ru-RU',
    'pt-BR',
    'JA_JP',
    'it-IT',
  ]) {
    let client, injection
    const elements = []
    const effects = []
    const createElement = (tag) => {
      const element = {
        tag,
        attributes: {},
        append() {},
        remove() {},
        addEventListener() {},
        setAttribute(key, value) {
          this.attributes[key] = value
        },
      }
      elements.push(element)
      return element
    }
    runInNewContext(source, {
      window: {
        __ModuleLoader__: {
          load: ({ factory }) => {
            client = factory((id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? {} : require(id)))
          },
        },
      },
      document: { createElement, head: { append() {} }, getElementById: () => undefined },
      clearTimeout,
    })
    const original = { options: { key: '@deepseek-ai/dsh-client-ui-sidebar-browser' }, component() {} }
    client.apply({
      get: () => ({
        rpc: {
          call: (_path, method) =>
            method.endsWith('/view')
              ? new Promise(() => {})
              : Promise.resolve({ ok: true, value: { status: 'idle', sequence: 0 } }),
        },
      }),
      locale: { getSnapshot: () => ({ active: language }) },
      effect: (effect) => effects.push(effect()),
      slots: {
        inject: (_, setup) => effects.push(setup()),
        entries: () => [original],
        subscribe: () => () => {},
        register: (options) => {
          injection = options.inject
          return () => {}
        },
      },
      sidebarRight: {
        openTabs: { subscribe: () => () => {} },
        mounted: { getSnapshot: () => undefined },
      },
    })
    const controller = injection('session', {})
    const unmount = controller.mount({ tabId: 'tab', viewportId: 'viewport' })
    const base = language.toLowerCase().split(/[-_]/)[0]
    const expected = JSON.parse(
      await readFile(new URL(`../locale/${base === 'it' ? 'en' : base}.json`, import.meta.url), 'utf8')
    )
    assert.equal(elements.find((element) => element.tag === 'img').alt, expected.screen)
    assert.equal(elements.find((element) => element.tag === 'textarea').attributes['aria-label'], expected.screen)
    unmount()
    for (const dispose of effects.reverse()) await dispose?.()
  }
})

await test('기존 주소창과 사용자 입력이 도구와 같은 페이지를 제어하고 탭을 전환해도 각각의 페이지를 보존한다', async (t) => {
  const f = await fixture(t)
  const control = async (tab, action, value) => {
    const response = await f.control('a', tab, action, value)
    assert.equal(response.status, 200)
    assert.equal((await response.json()).result.ok, true)
  }
  await f.execute('a', 'open', ['https://agent.example/'])
  await control('one', 'activate')
  assert.equal(f.sessions.size, 1)
  await control('one', 'open', 'https://user.example/')
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['url'])).output), { url: 'https://user.example/' })
  await control('one', 'input', { type: 'input_keyboard', eventType: 'keyDown', text: '사용자 입력😀' })
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['text'])).output), { text: '사용자 입력😀' })
  await control('two', 'activate')
  await control('two', 'open', 'https://second.example/')
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['url'])).output), { url: 'https://second.example/' })
  await control('one', 'activate')
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['url'])).output), { url: 'https://user.example/' })
  await control('two', 'close')
  assert.equal(f.sessions.size, 1)
  assert.deepEqual(JSON.parse((await f.execute('a', 'get', ['text'])).output), { text: '사용자 입력😀' })
  assert.equal((await f.control('a', 'one', 'input', { type: 'eval', expression: 'bad' })).status, 400)
  f.setMode('workspace-write')
  const blocked = await f.control('a', 'one', 'input', { type: 'input_keyboard', eventType: 'keyDown', text: '차단' })
  assert.deepEqual((await blocked.json()).result, {
    ok: false,
    error: { code: 'permission', message: 'permission', details: {} },
  })
  assert.equal(f.sessions.size, 0)
})
