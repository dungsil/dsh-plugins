import type { PluginRecord, PluginRecordType, SessionEvent } from '@deepseek-ai/dsh-session'

/** Same grammar DSH enforces for `plugin:` record types. */
const PLUGIN_RECORD_TYPE = /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/u

/**
 * Read one committed event as a plugin record, matching DSH's `pluginRecordOf`.
 * The helper moved from `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-store` in
 * 0.2.3-alpha.4; this pure copy keeps the plugin working on every supported release.
 * @param event - any committed Session event.
 * @returns the record, or undefined when the event is not an ignorable `plugin:` record.
 */
export function pluginRecordOf(event: SessionEvent): PluginRecord | undefined {
  const type: string = event.type
  if (event.ignorable !== true || !PLUGIN_RECORD_TYPE.test(type)) return undefined
  return { type: type as PluginRecordType, seq: event.seq, time: event.time, data: event.data }
}
