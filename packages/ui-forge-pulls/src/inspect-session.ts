import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import * as sessionModule from '@deepseek-ai/dsh-session'
import {
  SessionLogOffset,
  type Session,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
  type SessionSeq,
} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'

/** Session data accepted by `ctx.sessions.prepare()` on DSH versions whose store constructs Sessions over data. */
type SessionData = Parameters<Context['sessions']['prepare']>[0]

/** `Session.create()` of DSH versions before the runtime class moved to the Session Store package. */
interface LegacySessionClass {
  create(id: SessionId, events: readonly SessionEvent[], header: SessionHeader, inheritedEventCount: number): Session
}

interface StoredLog {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly events: readonly SessionEvent[]
}

/**
 * The runtime `Session` class that older `@deepseek-ai/dsh-session` releases export. A namespace read keeps newer
 * releases, which export the type only, loadable.
 */
function legacySessionClass(): LegacySessionClass | undefined {
  const candidate = (sessionModule as unknown as { readonly Session?: Partial<LegacySessionClass> }).Session
  return typeof candidate?.create === 'function' ? (candidate as LegacySessionClass) : undefined
}

/**
 * In-memory data for one inspection. Construction may append the resume marker; it never reaches storage.
 */
class InspectionSessionData implements SessionData {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly #events: SessionEvent[]
  #snapshot: readonly SessionEvent[] | undefined
  readonly #folds = new WeakMap<object, { state: unknown; seq: number }>()

  constructor(log: StoredLog) {
    this.header = log.header
    this.inheritedEventCount = log.inheritedEventCount
    this.#events = [...log.events]
  }

  get seq(): SessionLogOffset {
    return SessionLogOffset(this.#events.length)
  }

  get isEmpty(): boolean {
    return this.#events.length === 0
  }

  eventAt(seq: SessionSeq): SessionEvent | undefined {
    return this.#events[seq]
  }

  snapshotEvents(from: number = 0, to: number = this.#events.length): readonly SessionEvent[] {
    if (from === 0 && to === this.#events.length) return (this.#snapshot ??= Object.freeze([...this.#events]))
    return Object.freeze(this.#events.slice(from, to))
  }

  async readEvents(from?: SessionLogOffset, to?: SessionLogOffset): Promise<readonly SessionEvent[]> {
    return this.snapshotEvents(from, to)
  }

  evaluateState<S>(definition: {
    readonly init: (header: SessionHeader, inheritedEventCount: SessionLogOffset) => S
    readonly apply: (state: S, event: SessionEvent) => S
  }): S {
    const fold = this.#folds.get(definition) ?? {
      state: definition.init(this.header, this.inheritedEventCount),
      seq: 0,
    }
    let state = fold.state as S
    for (let seq = fold.seq; seq < this.#events.length; seq++) state = definition.apply(state, this.#events[seq]!)
    this.#folds.set(definition, { state, seq: this.#events.length })
    return state
  }

  fork(): Promise<never> {
    return Promise.reject(new Error(`session "${this.header.id}" is opened for inspection only`))
  }

  append(events: readonly SessionEvent[]): void {
    this.#events.push(...events)
    this.#snapshot = undefined
  }

  async flush(): Promise<void> {}

  async close(): Promise<void> {}

  readonlyView(): this {
    return this
  }
}

async function readStoredLog(ctx: Context, id: SessionId, signal: AbortSignal): Promise<StoredLog> {
  const data = ctx.get('sessionData')
  if (data) {
    const source = await data.open(id, { mode: 'read', signal })
    return { header: source.header, inheritedEventCount: source.inheritedEventCount, events: source.snapshotEvents() }
  }
  const handle = await ctx.sessionPersistence.open(id, 'read', { signal })
  try {
    const { events } = await handle.read(undefined, undefined, { signal })
    return { header: handle.header, inheritedEventCount: SessionLogOffset(handle.inheritedEventCount), events }
  } finally {
    await handle.close()
  }
}

export async function inspectSession(ctx: Context, id: SessionId, signal: AbortSignal): Promise<Session> {
  signal.throwIfAborted()
  const live = ctx.get('agents')?.get(id)
  if (live) return live.session
  const legacy = legacySessionClass()
  if (legacy) {
    const handle = await ctx.sessionPersistence.open(id, 'read', { signal })
    try {
      const { events } = await handle.read(undefined, undefined, { signal })
      signal.throwIfAborted()
      return legacy.create(id, events, handle.header, handle.inheritedEventCount)
    } finally {
      await handle.close()
    }
  }
  const sessions = ctx.get('sessions')
  if (!sessions) throw new Error('unavailable')
  const current = sessions.get(id)
  if (current) return current
  const log = await readStoredLog(ctx, id, signal)
  signal.throwIfAborted()
  try {
    return sessions.prepare(new InspectionSessionData(log), { mode: 'restore' })
  } catch (error) {
    // The Session may have become live while its stored log was read.
    const raced = sessions.get(id)
    if (raced) return raced
    throw error
  }
}
