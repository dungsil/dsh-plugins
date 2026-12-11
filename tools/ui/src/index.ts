export * from './settings.js'
export { ButtonPicker } from './button-picker.js'
export { PluginPage } from './page.js'
export { pageStyles } from './page-styles.js'
export { AnnotatedDiffBlock, annotatedDiffStyles } from './annotated-diff.js'

// Keep upstream primitives behind this facade without changing their props or identity.
export {
  Button,
  DiffBlock,
  DisclosureRow,
  Input,
  MarkdownDelegateProvider,
  MarkdownText,
  Menu,
  MenuItemButton,
  Modal,
  Pill,
  SegmentedControl,
  SegmentedTabs,
  StateDot,
  Switch,
  Tag,
  Tooltip,
  useMarkdownDelegate,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'
