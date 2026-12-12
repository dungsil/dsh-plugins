/**
 * Plugin record writing that works across DSH releases.
 *
 * Up to 0.2.3-alpha.2 `appendPluginRecord` and `pluginRecordOf` were exported by
 * `@deepseek-ai/dsh-session`. From 0.2.3-alpha.4 they live in `@deepseek-ai/dsh-session-store`,
 * which did not exist before. Reading is a pure check of the committed event and lives in
 * `projection.ts`. Writing commits through a module-private method of the host's `Session`
 * class, so the writer must come from the host module instance and is detected at runtime.
 */
import * as SessionModule from '@deepseek-ai/dsh-session'
import type { PluginRecordMap, PluginRecordType } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'

type HostSession = Agent['session']
type PluginRecordWriter = (session: HostSession, type: PluginRecordType, data: unknown) => unknown

/** Kept as a non-literal so the bundler leaves the import to the host resolver. */
const SESSION_STORE_MODULE: string = '@deepseek-ai/dsh-session-store'

const writerOf = (module: unknown): PluginRecordWriter | undefined => {
  const candidate = (module as { readonly appendPluginRecord?: unknown } | undefined)?.appendPluginRecord
  return typeof candidate === 'function' ? (candidate as PluginRecordWriter) : undefined
}

let writer: Promise<PluginRecordWriter> | undefined

const resolveWriter = async (): Promise<PluginRecordWriter> => {
  const legacy = writerOf(SessionModule)
  if (legacy !== undefined) return legacy
  const store = writerOf(await import(SESSION_STORE_MODULE))
  if (store !== undefined) return store
  throw new Error('appendPluginRecord is not available from the host DSH session packages')
}

/**
 * Append one plugin record through the host's session package.
 * @param session - the host Session that receives the record.
 * @param type - declared plugin record type.
 * @param data - JSON payload.
 * @throws when the host exposes no plugin record writer or the append is rejected.
 */
export async function appendPluginRecord<K extends Extract<keyof PluginRecordMap, PluginRecordType>>(
  session: HostSession,
  type: K,
  data: NoInfer<PluginRecordMap[K]>
): Promise<void> {
  const pending = (writer ??= resolveWriter())
  let append: PluginRecordWriter
  try {
    append = await pending
  } catch (error) {
    // Allow a later attempt to resolve again instead of caching one failed lookup.
    if (writer === pending) writer = undefined
    throw error
  }
  append(session, type, data)
}
