import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import fc from 'fast-check'
import { dictionaries } from '../src/locale.ts'
import { createScheduleLink } from '../src/schedule-link.ts'
import { createSnoozeState } from '../src/snooze-state.ts'
import { createAgentWake, createAgentChoice } from '../src/agent-wake.ts'
import { createAutomationVisibility, AUTOMATION_VISIBLE_KEY } from '../src/automation-visibility.ts'
import { SNOOZE_KEY } from '../src/snooze.ts'

const source = stripTypeScriptTypes(await readFile(new URL('../src/client.ts', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '')
  .replace(/^export /gm, '')
const selectedKey = 'dungsil.sidebar-inbox.selected-sort.v1'

function harness({ saved = [], orderBy = 'updated', groupBy = 'workspace', denied = false } = {}) {
  const storage = new Map(saved)
  const listeners = new Set()
  const dataListeners = new Set()
  let snapshot = { orderBy, groupBy, sessionOrderByAccount: {} }
  const view = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    store: {
      set(value) {
        snapshot = value
        for (const listener of listeners) listener()
      },
    },
  }
  let mount, option
  const context = {
    localStorage: {
      getItem(key) {
        if (denied) throw new Error('denied')
        return storage.get(key) ?? null
      },
      setItem(key, value) {
        if (denied) throw new Error('denied')
        storage.set(key, value)
      },
    },
    placeSessions: () => ({ order: [], placements: new Map() }),
    installHeadings: () => ({ refresh() {}, dispose() {} }),
    installSortOption: (value) => {
      option = value
      return { refresh() {}, dispose() {} }
    },
    dictionaries,
    createWorktreeActivity: () => ({ active: new Set(), attach: () => () => {}, dispose() {}, reconcile() {} }),
    WORKTREE_INJECT: [],
    SCHEDULE_INJECT: [],
    createScheduleLink,
    createSnoozeState,
    createAgentWake,
    createAgentChoice,
    createAutomationVisibility,
    SNOOZE_KEY,
    AUTOMATION_VISIBLE_KEY,
    NS: 'inbox',
  }
  runInNewContext(`${source}\nglobalThis.apply = apply`, context)
  const store = (value) => ({
    getSnapshot: () => value,
    subscribe(listener) {
      dataListeners.add(listener)
      return () => dataListeners.delete(listener)
    },
  })
  const status = { sessionStatus: store(new Map()) }
  const ctx = {
    effect: (callback) => callback(),
    inject: () => {},
    locale: {
      register() {},
      bind: () => (key) => key,
      getSnapshot: () => ({ active: 'en' }),
      subscribe: () => () => {},
    },
    slots: {
      inject: (_name, callback) => {
        mount = callback
      },
      entries: () => [{ registrant: '@deepseek-ai/dsh-client-ui-workspace', store: { create: () => view } }],
    },
    sessions: { list: store({ phase: 'ready' }) },
    workspaces: { list: store({ phase: 'ready', pinnedSessionIds: [], archivedSessionIds: [] }) },
    uiSession: status,
  }
  context.apply(ctx)
  return {
    storage,
    mount: () => mount(),
    snapshot: () => snapshot,
    active: () => option.isActive(),
    set: (patch) => view.store.set({ ...snapshot, ...patch }),
    toggle: () => option.onToggle(),
  }
}

await test('마운트가 강제한 flat 그룹은 해제할 때 원래 그룹으로 되돌린다', () => {
  fc.assert(
    fc.property(fc.constantFrom('workspace', 'account', 'project', 'none'), (groupBy) => {
      const app = harness({ groupBy })
      const dispose = app.mount()
      assert.equal(app.snapshot().groupBy, 'flat')
      dispose()
      assert.equal(app.snapshot().groupBy, groupBy)
    }),
    { numRuns: 20 }
  )
})

await test('저장된 정렬 선택은 호스트가 정렬값을 바꿔도 재시작 후 그대로 복원한다', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('manual', 'updated', 'agent-activity'),
      fc.constantFrom('manual', 'updated'),
      (selected, orderBy) => {
        const app = harness({ saved: [[selectedKey, selected]], orderBy })
        app.mount()
        assert.equal(app.snapshot().orderBy, selected)
        if (selected === 'agent-activity') assert.equal(app.snapshot().groupBy, 'flat')
      }
    ),
    { numRuns: 30 }
  )
})

await test('이미 선택된 에이전트 활동을 다시 선택해도 선택과 저장값이 유지된다', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 3 }), (presses) => {
      const app = harness()
      app.mount()
      for (let press = 0; press < presses; press++) app.toggle()
      assert.equal(app.active(), true)
      assert.equal(app.snapshot().orderBy, 'agent-activity')
      assert.equal(app.storage.get(selectedKey), 'agent-activity')
    }),
    { numRuns: 20 }
  )
})

await test('신규 설치는 호스트의 초기 그룹과 정렬에 관계없이 에이전트 활동을 선택한다', () => {
  fc.assert(
    fc.property(fc.constantFrom('workspace', 'account'), fc.constantFrom('manual', 'updated'), (groupBy, orderBy) => {
      const app = harness({ groupBy, orderBy })
      app.mount()
      assert.equal(app.snapshot().orderBy, 'agent-activity')
      assert.equal(app.snapshot().groupBy, 'flat')
    }),
    { numRuns: 20 }
  )
})
