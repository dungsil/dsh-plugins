/**
 * The model catalog fields this plugin reads.
 *
 * DSH 0.2.3-alpha.4 moved `ModelProviderGroup` from
 * `@deepseek-ai/dsh-api-session-controller/types` to
 * `@deepseek-ai/dsh-api-settings-controller/types`, and
 * `ModelDirectoryState['groups']` no longer resolves without that package.
 * The runtime shape is unchanged across both releases, so this structural
 * subset keeps the plugin typed against either one.
 */
export interface ModelCatalogModel {
  readonly id: string
  readonly name: string
  readonly reasoning?: {
    readonly efforts: readonly { readonly id: string; readonly name: string }[]
    readonly defaultEffort?: string
  }
}

/** One provider and its successfully loaded models. */
export interface ModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly ModelCatalogModel[]
}
