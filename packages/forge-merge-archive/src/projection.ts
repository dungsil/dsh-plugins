import type { PluginRecord, PluginRecordType, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'

/**
 * A merged request stays in the session log forever. Recording which URLs were used for an
 * archive stops a later unarchive-and-resume from archiving the same session again on the next
 * poll. A new merge adds a URL, which re-arms the row.
 */
export const ARCHIVED_RECORD = 'plugin:forge-merge-archive/archived'

/** Same grammar DSH enforces for `plugin:` record types. */
const PLUGIN_RECORD_TYPE = /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u

/**
 * Read one committed event as a plugin record, matching DSH's `pluginRecordOf`. The helper
 * moved from `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-store` in 0.2.3-alpha.4;
 * this pure copy reads records the same way on every supported release.
 * @param event - any committed Session event.
 * @returns the record, or undefined when the event is not an ignorable `plugin:` record.
 */
export function pluginRecordOf(event: SessionEvent): PluginRecord | undefined {
  const type: string = event.type
  if (event.ignorable !== true || !PLUGIN_RECORD_TYPE.test(type)) return undefined
  return { type: type as PluginRecordType, seq: event.seq, time: event.time, data: event.data }
}

export interface MergeArchiveState {
  readonly archived: string[]
}

const recordSchema = z.object({ urls: z.array(z.string()) })

export const mergeArchiveProjection = {
  apply: (state, event) => {
    const record = pluginRecordOf(event)
    if (record?.type !== ARCHIVED_RECORD) return state
    const parsed = recordSchema.safeParse(record.data)
    if (!parsed.success) return state
    const added = parsed.data.urls.filter((url) => !state.archived.includes(url))
    return added.length === 0 ? state : { archived: [...state.archived, ...added] }
  },
  init: (): MergeArchiveState => ({ archived: [] }),
  key: 'forgeMergeArchive',
  stateSchema: z.object({ archived: z.array(z.string()) }),
  stateVersion: 1,
} satisfies ProjectionDefinition<'forgeMergeArchive', MergeArchiveState>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:forge-merge-archive/archived': { readonly urls: readonly string[] }
  }
}
