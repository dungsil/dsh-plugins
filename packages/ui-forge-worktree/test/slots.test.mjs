import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { runInThisContext } from 'node:vm'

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

await test('같은 ID의 낮은 우선순위는 기본 옵션만 교체하고 해제하면 원래 옵션을 복원한다', () => {
  const core = new SlotCore()
  core.register(
    {
      name: 'root',
      children: {
        'conversation.hero.options': { kind: 'list', scope: 'session' },
        'conversation.input.dock': { kind: 'list', scope: 'session' },
      },
    },
    () => null
  )
  const original = () => 'original'
  const progress = () => 'progress'
  core.register({ name: 'conversation.hero.options', id: 'forge-panel.worktree' }, original)
  core.register({ name: 'conversation.input.dock', id: 'forge-panel.worktree' }, progress)
  const remove = core.register(
    { name: 'conversation.hero.options', id: 'forge-panel.worktree', priority: -100 },
    () => null
  )
  assert.equal(core.entriesOfSlot('conversation.hero.options').length, 1)
  assert.equal(core.entriesOfSlot('conversation.hero.options')[0].component(), null)
  assert.equal(core.entriesOfSlot('conversation.input.dock')[0].component, progress)
  remove()
  assert.equal(core.entriesOfSlot('conversation.hero.options')[0].component, original)
  assert.equal(core.entriesOfSlot('conversation.input.dock')[0].component, progress)
})
