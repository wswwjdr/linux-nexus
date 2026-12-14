import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileSymlink,
  FileTerminal,
  FileText,
  FileVideo,
  Folder,
  FolderSymlink,
  Link2,
  ScrollText,
} from 'lucide-react'
import { tr } from '@shared/i18n/messages'
import type { RemoteEntry } from '@shared/types'

export type FileIconCategory =
  | 'folder'
  | 'symlink'
  | 'script'
  | 'code'
  | 'markdown'
  | 'video'
  | 'audio'
  | 'image'
  | 'archive'
  | 'log'
  | 'pdf'
  | 'default'

const SCRIPT_EXTS = new Set(['sh', 'bash', 'zsh', 'fish', 'ksh', 'csh', 'bat', 'cmd', 'ps1'])
const MARKDOWN_EXTS = new Set(['md', 'mdx', 'markdown', 'rst', 'txt'])
const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp',
  'cs', 'rb', 'php', 'swift', 'scala', 'lua', 'r', 'sql', 'html', 'htm', 'css', 'scss', 'less',
  'vue', 'svelte', 'xml', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'env', 'dockerfile', 'makefile',
])
const JSON_EXTS = new Set(['json', 'jsonc', 'json5'])
const VIDEO_EXTS = new Set(['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv', 'wmv', 'ts'])
const AUDIO_EXTS = new Set(['wav', 'mp3', 'm4a', 'flac', 'ogg', 'aac', 'opus', 'wma'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico', 'avif', 'tiff'])
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'zst', 'deb', 'rpm'])
const LOG_EXTS = new Set(['log', 'out', 'err'])
const SHEET_EXTS = new Set(['csv', 'tsv', 'xls', 'xlsx'])

/** Extracts the lowercase extension or special filename token for icon classification. */
function extensionOf(name: string): string {
  const lower = name.toLowerCase()
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile'
  if (lower === 'makefile' || lower === 'gnumakefile') return 'makefile'
  if (lower.startsWith('.env')) return 'env'
  const dot = lower.lastIndexOf('.')
  return dot > 0 ? lower.slice(dot + 1) : ''
}

/** Classifies a remote entry into a visual icon & color category. */
export function classifyFileIcon(entry: Pick<RemoteEntry, 'name' | 'type'>): FileIconCategory {
  if (entry.type === 'directory') return 'folder'
  if (entry.type === 'symlink') return 'symlink'
  const ext = extensionOf(entry.name)
  if (!ext) return 'default'
  if (SCRIPT_EXTS.has(ext)) return 'script'
  if (ext === 'pdf') return 'pdf'
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (JSON_EXTS.has(ext) || CODE_EXTS.has(ext)) return 'code'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (ARCHIVE_EXTS.has(ext)) return 'archive'
  if (LOG_EXTS.has(ext)) return 'log'
  return 'default'
}

/** Classifies a Unix permission string (octal or symbolic) for subtle badge styling. */
export function permissionTone(permissions: string, type: RemoteEntry['type']): 'exec' | 'private' | 'standard' {
  const trimmed = permissions.trim()
  if (/^[0-7]{3,4}$/.test(trimmed)) {
    const mode = trimmed.slice(-3)
    if (mode === '600' || mode === '400' || mode === '700') return 'private'
    if (type === 'file' && (Number(mode[0]) & 1) === 1) return 'exec'
  } else if (trimmed.length >= 9) {
    if (trimmed.endsWith('------')) return 'private'
    if (type === 'file' && trimmed.includes('x')) return 'exec'
  }
  return 'standard'
}

/**
 * Renders a color-coded, file-type-aware Lucide icon for a remote directory entry.
 * @param props Remote entry metadata and size variant.
 * @returns The typed file icon element.
 */
export function FileEntryIcon({
  entry,
  large = false,
}: {
  entry: Pick<RemoteEntry, 'name' | 'type' | 'targetType'>
  large?: boolean
}) {
  const size = large ? 28 : 16
  if (entry.type === 'directory') {
    return <Folder size={large ? 30 : 17} fill="currentColor" strokeWidth={large ? 1.6 : 1.75} />
  }
  if (entry.type === 'symlink') {
    if (entry.targetType === 'directory') {
      return <FolderSymlink size={size} className="directory-link-icon" role="img" aria-label={tr('files.directorySymlink')} />
    }
    if (entry.targetType === 'file') {
      return <FileSymlink size={size} role="img" aria-label={tr('files.fileSymlink')} />
    }
    return <Link2 size={size} role="img" aria-label={tr('files.symbolicLink')} />
  }

  const ext = extensionOf(entry.name)
  if (SCRIPT_EXTS.has(ext)) return <FileTerminal size={size} />
  if (JSON_EXTS.has(ext)) return <FileJson size={size} />
  if (SHEET_EXTS.has(ext)) return <FileSpreadsheet size={size} />
  if (CODE_EXTS.has(ext)) return <FileCode2 size={size} />
  if (VIDEO_EXTS.has(ext)) return <FileVideo size={size} />
  if (AUDIO_EXTS.has(ext)) return <FileAudio size={size} />
  if (IMAGE_EXTS.has(ext)) return <FileImage size={size} />
  if (ARCHIVE_EXTS.has(ext)) return <FileArchive size={size} />
  if (LOG_EXTS.has(ext)) return <ScrollText size={size} />
  if (MARKDOWN_EXTS.has(ext) || ext === 'pdf') return <FileText size={size} />
  return <File size={size} />
}
