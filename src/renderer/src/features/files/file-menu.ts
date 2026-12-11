import { type MessageValue, msg, renderMessage, tr } from '@shared/i18n/messages'
import type { FileTypeExtensions, RemoteEntry, SearchResultTarget } from '@shared/types'
import type { PreviewType } from '@shared/file-type-registry'
import { classifyFileTypeCategories, fileTypeDefinition } from '@shared/file-type-registry'
import { previewTypesForFile, previewTypeLabels } from '@shared/preview-file-type'
import { archiveBaseName, archiveFormatForName } from '@shared/archive'
import type { SessionTab, SortColumn, SortDirection } from '@/app-types'
import { fileShortcuts, type KeyboardShortcut } from '@/keyboard-shortcuts'
import type { OperationExecutionStrategy, PasteStrategy } from '@shared/types'

export type FileMenuIcon =
  | 'arrow-down'
  | 'arrow-up'
  | 'arrow-up-down'
  | 'archive'
  | 'check'
  | 'clipboard-paste'
  | 'copy'
  | 'eye'
  | 'file-text'
  | 'folder-open'
  | 'folder-plus'
  | 'folder-up'
  | 'info'
  | 'pencil'
  | 'play'
  | 'plus'
  | 'scissors'
  | 'terminal'
  | 'trash'
  | 'upload'

type FileMenuCommand =
  | { type: 'preview'; previewType: PreviewType }
  | { type: 'preview-log' }
  | { type: 'extract-archive'; target: 'current-directory' | 'archive-directory' | 'choose-directory'; strategy: OperationExecutionStrategy }
  | { type: 'run-script' }
  | { type: 'adjust-script-command' }
  | { type: 'download' }
  | { type: 'add-to-assistant' }
  | { type: 'open-local' }
  | { type: 'copy' }
  | { type: 'cut' }
  | { type: 'paste'; strategy: PasteStrategy }
  | { type: 'copy-path' }
  | { type: 'rename' }
  | { type: 'delete' }
  | { type: 'create-directory' }
  | { type: 'upload-files' }
  | { type: 'upload-folder' }
  | { type: 'open-location' }
  | { type: 'properties' }

type FileMenuSortAction =
  | { type: 'sort-column'; column: SortColumn }
  | { type: 'sort-direction'; direction: SortDirection }

export type FileMenuAction = FileMenuCommand | FileMenuSortAction

type FileMenuItem = {
  id: string
  label: MessageValue
  icon?: FileMenuIcon
  disabled?: boolean
  disabledReason?: MessageValue
  description?: MessageValue
  shortcut?: KeyboardShortcut
}

export type FileMenuActionNode = FileMenuItem & { kind: 'action'; action: FileMenuCommand }
export type FileMenuChoiceNode = FileMenuItem & { kind: 'choice'; checked: boolean; action: FileMenuSortAction }

export type FileMenuNode = FileMenuActionNode | FileMenuChoiceNode
  | { kind: 'submenu'; id: string; label: MessageValue; icon: FileMenuIcon; children: FileMenuNode[]; disabled?: boolean; disabledReason?: MessageValue }
  | { kind: 'separator'; id: string }

type DirectoryMenuTarget = { kind: 'directory-background'; directory: string; canPaste: boolean }

type EntryMenuTarget =
  | { kind: 'single-entry'; entry: RemoteEntry; canPaste: boolean }
  | { kind: 'multiple-entries'; entries: RemoteEntry[]; canPaste: boolean }
  | { kind: 'search-result'; result: SearchResultTarget }

export type FileContextMenuTarget = EntryMenuTarget | DirectoryMenuTarget
export type FileContextMenuContext = EntryMenuTarget | (DirectoryMenuTarget & { sort: SessionTab['sort'] })

export interface FileContextMenuStrategy {
  readonly id: string
  readonly group: 'specialized' | 'common'
  matches(context: FileContextMenuContext, fileTypeExtensions: FileTypeExtensions): boolean
  contribute(context: FileContextMenuContext, fileTypeExtensions: FileTypeExtensions): FileMenuNode[]
}

/**
 * Builds a selectable file menu action.
 * @param id Stable menu item identifier.
 * @param label Display text for the action.
 * @param icon Optional icon shown next to the label.
 * @param menuAction Command dispatched on selection.
 * @param options Optional menu state, description, and keyboard binding.
 * @returns An action node for the file context menu.
 */
const action = (
  id: string,
  label: MessageValue,
  icon: FileMenuIcon | undefined,
  menuAction: FileMenuCommand,
  options: Pick<FileMenuActionNode, 'disabled' | 'disabledReason' | 'description' | 'shortcut'> = {},
): FileMenuActionNode => ({ kind: 'action', id, label, icon, action: menuAction, ...options })

/**
 * Builds a choice that updates the current sort setting in place.
 * @param id Stable menu item identifier.
 * @param label Display text for the choice.
 * @param sortAction Sort setting to update.
 * @param checked Whether the choice matches the current sort setting.
 * @returns A radio menu item with its current selection state.
 */
function sortChoice(id: string, label: MessageValue, sortAction: FileMenuSortAction, checked: boolean): FileMenuChoiceNode {
  return { kind: 'choice', id, label, action: sortAction, checked, icon: checked ? 'check' : undefined }
}

const overwriteAndSkipStrategies: Array<{ strategy: PasteStrategy; label: MessageValue; description: MessageValue }> = [
  { strategy: 'force', label: msg('files.overwriteExistingFiles'), description: msg('files.replaceFilesWithTheSameNameAtTheDestination') },
  { strategy: 'skip', label: msg('files.skipExistingFiles'), description: msg('files.keepExistingFilesAndProcessTheRemainingFiles') },
]

/**
 * Builds the submenu for pasting with or without replacing existing files.
 * @param disabled Whether the current context can accept a paste.
 * @param targetsCurrentDirectory Whether the menu and keyboard shortcut paste to the same directory.
 * @returns The paste submenu and its strategy actions.
 */
function pasteStrategyMenu(disabled: boolean, targetsCurrentDirectory: boolean): FileMenuNode {
  const disabledReason = disabled ? tr('files.cannotPasteHere') : undefined
  return {
    kind: 'submenu',
    id: 'paste-strategy',
    label: tr('connections.paste'),
    icon: 'clipboard-paste',
    disabled,
    disabledReason,
    children: overwriteAndSkipStrategies.map(({ strategy, label, description }) => action(
      'paste-' + strategy,
      label,
      undefined,
      { type: 'paste', strategy },
      {
        disabled,
        disabledReason,
        description,
        shortcut: targetsCurrentDirectory && strategy === 'force' ? fileShortcuts.paste : undefined,
      },
    )),
  }
}

function fileForContext(context: FileContextMenuContext): Pick<RemoteEntry, 'name' | 'path' | 'type'> | null {
  if (context.kind === 'single-entry') return context.entry
  if (context.kind === 'search-result') return context.result
  return null
}

function matchingCapabilities(context: FileContextMenuContext, fileTypeExtensions: FileTypeExtensions) {
  const entry = fileForContext(context)
  if (!entry || entry.type !== 'file') return new Set()
  return new Set(classifyFileTypeCategories(entry.name, fileTypeExtensions)
    .flatMap((category) => fileTypeDefinition(category).menuCapabilities))
}

const previewStrategy: FileContextMenuStrategy = {
  id: 'file-previews',
  group: 'specialized',
  matches(context, fileTypeExtensions) {
    const entry = fileForContext(context)
    return Boolean(entry?.type === 'file' && previewTypesForFile(entry.name, fileTypeExtensions).length)
  },
  contribute(context, fileTypeExtensions) {
    const entry = fileForContext(context)
    if (!entry || entry.type !== 'file') return []
    const types = previewTypesForFile(entry.name, fileTypeExtensions)
    if (types.length === 1) return [action('preview', tr('files.preview'), 'eye', { type: 'preview', previewType: types[0] })]
    return [{
      kind: 'submenu',
      id: 'preview',
      label: tr('files.preview'),
      icon: 'eye',
      children: types.map((previewType) => action(
        'preview-' + previewType,
        renderMessage(previewTypeLabels[previewType]),
        'eye',
        { type: 'preview', previewType },
      )),
    }]
  },
}

const reversePreviewStrategy: FileContextMenuStrategy = {
  id: 'reverse-preview',
  group: 'specialized',
  matches(context, fileTypeExtensions) {
    return matchingCapabilities(context, fileTypeExtensions).has('reverse-preview')
  },
  contribute() {
    return [action('preview-log', tr('files.reversePreview'), 'file-text', { type: 'preview-log' })]
  },
}

const scriptExecutionStrategy: FileContextMenuStrategy = {
  id: 'script-execution',
  group: 'specialized',
  matches(context, fileTypeExtensions) {
    return matchingCapabilities(context, fileTypeExtensions).has('script-execution')
  },
  contribute() {
    return [{
      kind: 'submenu',
      id: 'script-execution',
      label: tr('files.run'),
      icon: 'terminal',
      children: [
        action('run-script', tr('files.run'), 'play', { type: 'run-script' }),
        action('adjust-run-script', tr('files.editAndRun'), 'pencil', { type: 'adjust-script-command' }),
      ],
    }]
  },
}

const archiveExtractionStrategy: FileContextMenuStrategy = {
  id: 'archive-extraction',
  group: 'specialized',
  matches(context) {
    const entry = fileForContext(context)
    return Boolean(entry?.type === 'file' && archiveFormatForName(entry.name))
  },
  contribute(context) {
    const entry = fileForContext(context)
    if (!entry) return []
    const destinations = [
      { target: 'current-directory' as const, id: 'current-directory', label: tr('files.currentPath') },
      { target: 'archive-directory' as const, id: 'archive-directory', label: archiveBaseName(entry.name) + '/' },
      { target: 'choose-directory' as const, id: 'choose-directory', label: tr('files.chooseDirectory') },
    ]
    return [{
      kind: 'submenu',
      id: 'extract-archive',
      label: tr('common.extract'),
      icon: 'archive',
      children: destinations.flatMap((destination, index) => [
        ...(index ? [{ kind: 'separator' as const, id: 'extract-' + destination.id + '-separator' }] : []),
        ...overwriteAndSkipStrategies.map(({ strategy, label }) => action(
          'extract-' + destination.id + '-' + strategy,
          msg('common.destinationAction', { destination: destination.label, action: label }),
          undefined,
          { type: 'extract-archive', target: destination.target, strategy },
        )),
      ]),
    }]
  },
}

const singleEntryStrategy: FileContextMenuStrategy = {
  id: 'single-entry-common',
  group: 'common',
  matches: (context) => context.kind === 'single-entry',
  /**
   * Lists actions for one entry and associates bindings that target that entry.
   * @param context Context of the selected entry.
   * @returns Menu actions for the entry type.
   */
  contribute(context) {
    if (context.kind !== 'single-entry') return []
    const { entry } = context
    if (entry.type !== 'file' && entry.type !== 'directory') {
      return [action('copy-path', tr('files.copyPath'), 'copy', { type: 'copy-path' })]
    }
    const isDirectory = entry.type === 'directory'
    return [
      ...(!isDirectory ? [openLocalAction()] : []),
      addToAssistantAction(),
      action('download', isDirectory ? tr('files.downloadFolder') : tr('files.downloadFile'), 'arrow-down', { type: 'download' }),
      action('copy', tr('common.copy'), 'copy', { type: 'copy' }, { shortcut: fileShortcuts.copy }),
      action('cut', tr('files.cut'), 'scissors', { type: 'cut' }, { shortcut: fileShortcuts.cut }),
      pasteStrategyMenu(!context.canPaste, !isDirectory),
      action('copy-path', tr('files.copyPath'), 'copy', { type: 'copy-path' }),
      action('rename', tr('files.rename'), 'pencil', { type: 'rename' }),
      action('delete', tr('files.delete'), 'trash', { type: 'delete' }, { shortcut: fileShortcuts.delete }),
    ]
  },
}

const multipleEntriesStrategy: FileContextMenuStrategy = {
  id: 'multiple-entries-common',
  group: 'common',
  matches: (context) => context.kind === 'multiple-entries',
  /**
   * Lists actions for a batch of selected entries.
   * @param context Context of the selected entries.
   * @returns Batch actions supported by the entire selection.
   */
  contribute(context) {
    if (context.kind !== 'multiple-entries') return []
    const { entries } = context
    const count = entries.length
    const allEntriesSupported = entries.every((entry) => entry.type === 'file' || entry.type === 'directory')
    const nodes: FileMenuNode[] = []
    if (allEntriesSupported) {
      nodes.push(
        action('download', tr('files.downloadItems', { "count": count }), 'arrow-down', { type: 'download' }),
        action('copy', tr('files.copyItems', { "count": count }), 'copy', { type: 'copy' }, { shortcut: fileShortcuts.copy }),
        action('cut', tr('files.cutItems', { "count": count }), 'scissors', { type: 'cut' }, { shortcut: fileShortcuts.cut }),
      )
    }
    if (allEntriesSupported) nodes.push(addToAssistantAction())
    nodes.push(pasteStrategyMenu(!context.canPaste, true))
    if (allEntriesSupported) {
      nodes.push(action('delete', tr('files.deleteItems', { "count": count }), 'trash', { type: 'delete' }, { shortcut: fileShortcuts.delete }))
    }
    return nodes
  },
}

const sortColumns: { column: SortColumn; label: MessageValue }[] = [
  { column: 'name', label: msg('common.name') },
  { column: 'modifiedAt', label: msg('files.dateModified') },
  { column: 'type', label: msg('files.type') },
  { column: 'size', label: msg('files.size') },
  { column: 'permissions', label: msg('files.permissions') },
]

const directoryBackgroundStrategy: FileContextMenuStrategy = {
  id: 'directory-background-common',
  group: 'common',
  matches: (context) => context.kind === 'directory-background',
  /**
   * Lists actions that target the current directory.
   * @param context Current directory and sort state.
   * @returns Actions available from the directory background.
   */
  contribute(context) {
    if (context.kind !== 'directory-background') return []
    return [
      {
        kind: 'submenu',
        id: 'sort',
        label: tr('files.sortBy'),
        icon: 'arrow-up-down',
        children: [
          ...sortColumns.map(({ column, label }) => sortChoice(
            'sort-' + column,
            label,
            { type: 'sort-column', column },
            context.sort.column === column,
          )),
          { kind: 'separator', id: 'sort-direction-separator' },
          sortChoice('sort-ascending', tr('files.ascending'), { type: 'sort-direction', direction: 'ascending' }, context.sort.direction === 'ascending'),
          sortChoice('sort-descending', tr('files.descending'), { type: 'sort-direction', direction: 'descending' }, context.sort.direction === 'descending'),
        ],
      },
      action('copy-path', tr('files.copyPath'), 'copy', { type: 'copy-path' }),
      pasteStrategyMenu(!context.canPaste, true),
      action('create-directory', tr('common.newFolder'), 'folder-plus', { type: 'create-directory' }),
      action('upload-files', tr('common.uploadFiles'), 'upload', { type: 'upload-files' }),
      action('upload-folder', tr('common.uploadFolder'), 'folder-up', { type: 'upload-folder' }),
    ]
  },
}

const searchResultStrategy: FileContextMenuStrategy = {
  id: 'search-result-common',
  group: 'common',
  matches: (context) => context.kind === 'search-result',
  contribute(context) {
    if (context.kind !== 'search-result') return []
    return [
      ...(context.result.type === 'file' ? [openLocalAction()] : []),
      addToAssistantAction(),
      action('open-location', tr('files.openContainingDirectory'), 'folder-open', { type: 'open-location' }),
    ]
  },
}

/** @returns The menu action for adding remote entries to the AI chat draft. */
function addToAssistantAction(): FileMenuActionNode {
  return action('add-to-assistant', tr('assistant.addReference'), 'plus', { type: 'add-to-assistant' })
}

/** Builds the common menu entry that opens a remote file in a local app. */
function openLocalAction(): FileMenuActionNode {
  return action('open-local', tr('localEdit.open'), 'folder-open', { type: 'open-local' })
}

const entryPropertiesStrategy: FileContextMenuStrategy = {
  id: 'entry-properties',
  group: 'common',
  matches: (context) => context.kind === 'single-entry' || context.kind === 'search-result',
  contribute: () => [action('properties', tr('files.properties'), 'info', { type: 'properties' })],
}

export const fileContextMenuStrategies: readonly FileContextMenuStrategy[] = [
  previewStrategy,
  reversePreviewStrategy,
  scriptExecutionStrategy,
  archiveExtractionStrategy,
  singleEntryStrategy,
  multipleEntriesStrategy,
  directoryBackgroundStrategy,
  searchResultStrategy,
  entryPropertiesStrategy,
]

export function resolveFileContextMenu(context: FileContextMenuContext, fileTypeExtensions: FileTypeExtensions): FileMenuNode[] {
  const specialized: FileMenuNode[] = []
  const common: FileMenuNode[] = []
  for (const strategy of fileContextMenuStrategies) {
    if (!strategy.matches(context, fileTypeExtensions)) continue
    const destination = strategy.group === 'specialized' ? specialized : common
    destination.push(...strategy.contribute(context, fileTypeExtensions))
  }
  if (specialized.length && common.length) specialized.push({ kind: 'separator', id: 'specialized-common-separator' })
  return [...specialized, ...common]
}
