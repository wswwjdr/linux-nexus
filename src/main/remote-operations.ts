import { diagnosticMessage, msg, LocalizedError, type MessageValue } from '../shared/i18n/messages'
import { posix } from 'node:path'
import type {
  FileTaskFailure,
  OperationExecutionRequest,
  OperationExecutionResult,
  OperationExecutionStrategy,
} from '@shared/types'
import { archiveBaseName, archiveFormatForName, type RemoteArchiveFormat } from '@shared/archive'
import { archiveCapabilities, fileCapabilities, operationCapabilityReport, requireCapabilities } from './server-capabilities'
import { offerFileDependencies } from './file-dependencies'
import { DependencyRequiredError } from '../shared/dependency-error'
import { buildRemoteCommand, executeRemoteCommand, RemoteCommandError, RemoteTerminationError } from './ssh-commands'
import { filesSession, normalizedRemotePath } from './remote-fs'
import { runFileTask, type FileTaskHandle } from './file-tasks'

interface ValidatedOperationRequest extends OperationExecutionRequest {
  outputDirectory?: string
}

function validateRequest(value: OperationExecutionRequest): ValidatedOperationRequest {
  if (!value || typeof value !== 'object'
    || typeof value.requestId !== 'string' || !value.requestId
    || typeof value.sessionId !== 'string' || !value.sessionId
    || !['copy', 'move', 'extract'].includes(value.operation)
    || !['force', 'skip', 'update'].includes(value.strategy)
    || !Array.isArray(value.sourcePaths)
    || value.sourcePaths.some((path) => typeof path !== 'string')) {
    throw new LocalizedError(msg('errors.invalidRemoteOperationParameters'))
  }
  const sourcePaths = value.sourcePaths.map(normalizedRemotePath)
  const targetDirectory = normalizedRemotePath(value.targetDirectory)
  if (value.operation === 'extract') {
    if (sourcePaths.length !== 0 || typeof value.archivePath !== 'string' || !value.archivePath
      || typeof value.wrapInDirectory !== 'boolean') {
      throw new LocalizedError(msg('errors.invalidExtractionParameters'))
    }
    const archivePath = normalizedRemotePath(value.archivePath)
    if (!archiveFormatForName(archivePath)) throw new LocalizedError(msg('errors.unsupportedArchiveFormat'))
    const outputDirectory = value.wrapInDirectory
      ? posix.join(targetDirectory, archiveBaseName(posix.basename(archivePath)))
      : targetDirectory
    return { ...value, sourcePaths, targetDirectory, archivePath, outputDirectory }
  }
  if (value.strategy === 'update') throw new LocalizedError(msg('errors.copyAndMoveOnlySupportOverwriteOrSkip'))
  if (sourcePaths.length === 0 || value.archivePath !== undefined || sourcePaths.includes('/')
    || new Set(sourcePaths).size !== sourcePaths.length) {
    throw new LocalizedError(msg('errors.invalidRemoteOperationSourcePaths'))
  }
  if (sourcePaths.some((sourcePath) => targetDirectory === sourcePath || targetDirectory.startsWith(sourcePath + '/'))) {
    throw new LocalizedError(msg('errors.cannotCopyOrMoveAFolderIntoItselfOrA'))
  }
  return { ...value, sourcePaths, targetDirectory }
}

const sharedRuntimePrelude = [
  'exec 8>&1',
  'exec 1>&2',
  'exec 9<&0',
  'exec </dev/null',
  'export LC_ALL=C',
  '',
  'active_pid=""',
  'watcher_pid=""',
  'active_tmp=""',
  'active_reserved=""',
  'err_file=""',
  'rc_file=""',
  'cancelled=0',
  '',
  'emit() {',
  '  local arg',
  '  for arg in "$@"; do',
  '    printf "%s\\0" "$arg" >&8',
  '  done',
  '}',
  '',
  'cleanup_active_artifacts() {',
  '  if [[ -n "$active_pid" ]]; then',
  '    kill -TERM "$active_pid" 2>/dev/null || :',
  '    wait "$active_pid" 2>/dev/null || :',
  '    active_pid=""',
  '  fi',
  '  if [[ -n "$active_tmp" ]]; then',
  '    rm -f -- "$active_tmp" 2>/dev/null || :',
  '    active_tmp=""',
  '  fi',
  '  if [[ -n "$active_reserved" ]]; then',
  '    if [[ -d "$active_reserved" && ! -L "$active_reserved" ]]; then',
  '      rmdir -- "$active_reserved" 2>/dev/null || :',
  '    else',
  '      rm -f -- "$active_reserved" 2>/dev/null || :',
  '    fi',
  '    active_reserved=""',
  '  fi',
  '}',
  '',
  'cleanup_all() {',
  '  trap - HUP INT TERM',
  '  if [[ -n "$watcher_pid" ]]; then',
  '    kill -TERM "$watcher_pid" 2>/dev/null || :',
  '    wait "$watcher_pid" 2>/dev/null || :',
  '    watcher_pid=""',
  '  fi',
  '  cleanup_active_artifacts',
  '  [[ -n "$err_file" ]] && rm -f -- "$err_file" 2>/dev/null || :',
  '  [[ -n "$rc_file" ]] && rm -f -- "$rc_file" 2>/dev/null || :',
  '}',
  '',
  'abort_now() {',
  '  cancelled=1',
  '  cleanup_active_artifacts',
  '  exit 130',
  '}',
  '',
  'trap cleanup_all EXIT',
  'trap abort_now HUP INT TERM',
  '',
  'if [[ -p /dev/fd/9 || -S /dev/fd/9 ]]; then',
  '  ( exec 8>&- 1>/dev/null 2>/dev/null; read -r -u 9 _ || :; kill -TERM $$ 2>/dev/null || : ) &',
  '  watcher_pid=$!',
  'fi',
  '',
  'run_child() {',
  '  : > "$err_file"',
  '  "$@" 2>"$err_file" &',
  '  active_pid=$!',
  '  local rc=0',
  '  wait "$active_pid" || rc=$?',
  '  active_pid=""',
  '  if (( cancelled )); then abort_now; fi',
  '  return "$rc"',
  '}',
  '',
  'make_temp_file() {',
  '  local dir=$1 prefix=$2',
  '  mktemp "${TMPDIR:-/tmp}/.${prefix}.XXXXXX" 2>/dev/null || mktemp -- "$dir/.${prefix}.XXXXXX"',
  '}',
  '',
  'read_err_file() {',
  '  local text=""',
  '  if [[ -n "$err_file" && -r "$err_file" ]]; then',
  '    text=$(<"$err_file")',
  '  fi',
  '  printf "%s" "${text:-Operation failed}"',
  '}',
].join('\n')

function buildCopyOrMoveScript(
  operation: 'copy' | 'move',
  strategy: OperationExecutionStrategy,
): string {
  const isCopy = operation === 'copy'
  const required = fileCapabilities[operation]

  return [
    'set -u',
    requireCapabilities(required),
    sharedRuntimePrelude,
    `operation=${operation}`,
    `strategy=${strategy}`,
    'target=$1; shift',
    '[[ -d "$target" ]] || { printf "%s\\n" "LINUX_NEXUS_DIAGNOSTIC:targetDirectory" >&2; exit 1; }',
    'err_file=$(make_temp_file "$target" "lnx-err") || { printf "Failed to create temporary control file\\n" >&2; exit 1; }',
    ...(!isCopy ? ['target_dev=$(stat -c "%d" -- "$target" 2>"$err_file") || { cat "$err_file" >&2; exit 1; }'] : []),
    '',
    'reserve_in_place() {',
    '  local source=$1 is_dir=$2 name stem extension="" destination reservation_error index=2',
    '  name=${source##*/}',
    '  stem=$name',
    '  if (( ! is_dir )); then',
    '    if [[ "${name:1}" == *.* ]]; then',
    '      stem=${name%.*}',
    '      extension=.${name##*.}',
    '    fi',
    '  fi',
    '  while :; do',
    '    (( cancelled )) && abort_now',
    '    destination="$target/$stem($index)$extension"',
    '    index=$((index + 1))',
    '    [[ ! -e "$destination" && ! -L "$destination" ]] || continue',
    '    if (( is_dir )); then',
    '      if reservation_error=$(mkdir -- "$destination" 2>&1); then',
    '        RESERVED_DEST=$destination',
    '        return 0',
    '      fi',
    '    else',
    '      if reservation_error=$( (set -o noclobber; : > "$destination") 2>&1); then',
    '        RESERVED_DEST=$destination',
    '        return 0',
    '      fi',
    '    fi',
    '    [[ -e "$destination" || -L "$destination" ]] && continue',
    '    RESERVED_ERR=$reservation_error',
    '    return 1',
    '  done',
    '}',
    '',
    'copy_regular_file() {',
    '  local src=$1 dest=$2 force_replace=$3 remove_src=$4',
    '  local dest_dir=${dest%/*}',
    '  dest_dir=${dest_dir:-/}',
    '  (( cancelled )) && abort_now',
    '  if (( ! force_replace )) && [[ "$strategy" == "skip" ]] && [[ -e "$dest" || -L "$dest" ]]; then',
    '    emit K',
    '    COPY_OUTCOME=skipped',
    '    return 0',
    '  fi',
    '  emit A "$src"',
    '  local tmp',
    '  if ! tmp=$(mktemp -- "$dest_dir/.lnx-copy.XXXXXX" 2>"$err_file"); then',
    '    emit F "$src" "$(read_err_file)"',
    '    COPY_OUTCOME=failed',
    '    return 1',
    '  fi',
    '  active_tmp=$tmp',
    '  if ! run_child cp --preserve=mode,timestamps -fT -- "$src" "$tmp"; then',
    '    rm -f -- "$tmp" 2>/dev/null || :',
    '    active_tmp=""',
    '    emit F "$src" "$(read_err_file)"',
    '    COPY_OUTCOME=failed',
    '    return 1',
    '  fi',
    '  local mv_flag="-fT"',
    '  if (( ! force_replace )) && [[ "$strategy" == "skip" ]]; then',
    '    mv_flag="-nT"',
    '  fi',
    '  if ! mv $mv_flag -- "$tmp" "$dest" 2>"$err_file"; then',
    '    rm -f -- "$tmp" 2>/dev/null || :',
    '    active_tmp=""',
    '    emit F "$src" "$(read_err_file)"',
    '    COPY_OUTCOME=failed',
    '    return 1',
    '  fi',
    '  if [[ "$mv_flag" == "-nT" && ( -e "$tmp" || -L "$tmp" ) ]]; then',
    '    rm -f -- "$tmp" 2>/dev/null || :',
    '    active_tmp=""',
    '    emit K',
    '    COPY_OUTCOME=skipped',
    '    return 0',
    '  fi',
    '  active_tmp=""',
    '  active_reserved=""',
    '  if (( remove_src )); then',
    '    if ! rm -f -- "$src" 2>"$err_file"; then',
    '      emit F "$src" "$(read_err_file)"',
    '      COPY_OUTCOME=failed',
    '      return 1',
    '    fi',
    '  fi',
    '  emit D',
    '  COPY_OUTCOME=done',
    '  return 0',
    '}',
    '',
    'copy_symlink_entry() {',
    '  local src=$1 dest=$2 force_replace=$3 remove_src=$4',
    '  (( cancelled )) && abort_now',
    '  if (( ! force_replace )) && [[ "$strategy" == "skip" ]] && [[ -e "$dest" || -L "$dest" ]]; then',
    '    emit K',
    '    COPY_OUTCOME=skipped',
    '    return 0',
    '  fi',
    '  emit A "$src"',
    '  local cp_flag="-fT"',
    '  if (( ! force_replace )) && [[ "$strategy" == "skip" ]]; then cp_flag="-nT"; fi',
    '  if ! cp -P $cp_flag -- "$src" "$dest" 2>"$err_file"; then',
    '    emit F "$src" "$(read_err_file)"',
    '    COPY_OUTCOME=failed',
    '    return 1',
    '  fi',
    '  if (( remove_src )); then',
    '    if ! rm -f -- "$src" 2>"$err_file"; then',
    '      emit F "$src" "$(read_err_file)"',
    '      COPY_OUTCOME=failed',
    '      return 1',
    '    fi',
    '  fi',
    '  emit D',
    '  COPY_OUTCOME=done',
    '  return 0',
    '}',
    '',
    'valid_sources=()',
    'source_kinds=()',
    'source_same_dir=()',
    'source_same_fs=()',
    'needs_deep_scan=0',
    '',
    'for source in "$@"; do',
    '  (( cancelled )) && abort_now',
    '  if [[ -L "$source" || ( ! -f "$source" && ! -d "$source" ) ]]; then',
    '    emit F "$source" "LINUX_NEXUS_DIAGNOSTIC:sourceType: $source"',
    '    continue',
    '  fi',
    '  parent=${source%/*}; parent=${parent:-/}',
    '  same_dir=0',
    '  if [[ "$target" -ef "$parent" ]]; then same_dir=1; fi',
    '  if [[ -d "$source" ]]; then kind=d; else kind=f; fi',
    ...(isCopy
      ? ['  same_fs=0', '  needs_deep_scan=1']
      : [
          '  src_dev=$(stat -c "%d" -- "$source" 2>"$err_file") || { emit F "$source" "$(read_err_file)"; continue; }',
          '  same_fs=0',
          '  if [[ "$src_dev" == "$target_dev" ]]; then same_fs=1; fi',
          '  if (( ! same_dir && ! same_fs )); then needs_deep_scan=1; fi',
        ]),
    '  valid_sources+=("$source")',
    '  source_kinds+=("$kind")',
    '  source_same_dir+=("$same_dir")',
    '  source_same_fs+=("$same_fs")',
    'done',
    '',
    'if (( ${#valid_sources[@]} == 0 )); then',
    '  emit T 0',
    '  exit 0',
    'fi',
    '',
    ...(!isCopy ? [
      'if (( ! needs_deep_scan )); then',
      '  emit T "${#valid_sources[@]}"',
      '  for i in "${!valid_sources[@]}"; do',
      '    (( cancelled )) && abort_now',
      '    src=${valid_sources[$i]}',
      '    same_dir=${source_same_dir[$i]}',
      '    if (( same_dir )); then',
      '      emit D',
      '      continue',
      '    fi',
      '    dest="$target/${src##*/}"',
      '    if [[ "$strategy" == "skip" ]] && [[ -e "$dest" || -L "$dest" ]]; then',
      '      emit K',
      '      continue',
      '    fi',
      '    emit A "$src"',
      '    mv_flag="-fT"',
      '    if [[ "$strategy" == "skip" ]]; then mv_flag="-nT"; fi',
      '    if ! mv $mv_flag -- "$src" "$dest" 2>"$err_file"; then',
      '      emit F "$src" "$(read_err_file)"',
      '      continue',
      '    fi',
      '    if [[ "$mv_flag" == "-nT" && ( -e "$src" || -L "$src" ) ]]; then',
      '      emit K',
      '      continue',
      '    fi',
      '    emit D',
      '  done',
      '  exit 0',
      'fi',
    ] : []),
    '',
    'item_src=()',
    'item_dest=()',
    'item_type=()',
    'item_root=()',
    'item_flags=()',
    'root_src=()',
    'root_dest=()',
    'scanned_items=0',
    'last_scan_sec=$SECONDS',
    'emit S 0',
    '',
    'for i in "${!valid_sources[@]}"; do',
    '  (( cancelled )) && abort_now',
    '  src=${valid_sources[$i]}',
    '  kind=${source_kinds[$i]}',
    '  same_dir=${source_same_dir[$i]}',
    '  same_fs=${source_same_fs[$i]}',
    '  root_idx=${#root_src[@]}',
    '  root_src+=("$src")',
    '',
    ...(!isCopy ? [
      '  if (( same_dir )); then',
      '    root_dest+=("$src")',
      '    item_src+=("$src"); item_dest+=("$src"); item_type+=(noop); item_root+=("$root_idx"); item_flags+=(0)',
      '    scanned_items=$((scanned_items + 1))',
      '    emit S "$scanned_items"',
      '    continue',
      '  fi',
      '  if (( same_fs )); then',
      '    dest="$target/${src##*/}"',
      '    root_dest+=("$dest")',
      '    item_src+=("$src"); item_dest+=("$dest"); item_type+=(fastmv); item_root+=("$root_idx"); item_flags+=(8)',
      '    scanned_items=$((scanned_items + 1))',
      '    emit S "$scanned_items"',
      '    continue',
      '  fi',
    ] : []),
    '',
    '  force_flag=0',
    '  reserved_flag=0',
    '  remove_flag=0',
    ...(isCopy ? [
      '  if (( same_dir )); then',
      '    is_dir=0; [[ "$kind" == "d" ]] && is_dir=1',
      '    RESERVED_DEST=""; RESERVED_ERR=""',
      '    if ! reserve_in_place "$src" "$is_dir"; then',
      '      emit F "$src" "${RESERVED_ERR:-Failed to reserve copy name}"',
      '      root_dest+=("")',
      '      continue',
      '    fi',
      '    dest_root=$RESERVED_DEST',
      '    force_flag=1',
      '    reserved_flag=4',
      '  else',
      '    dest_root="$target/${src##*/}"',
      '  fi',
    ] : [
      '  dest_root="$target/${src##*/}"',
      '  remove_flag=2',
    ]),
    '  root_dest+=("$dest_root")',
    '',
    '  if [[ "$kind" == "f" ]]; then',
    '    item_src+=("$src"); item_dest+=("$dest_root"); item_type+=(f); item_root+=("$root_idx"); item_flags+=("$(( force_flag | remove_flag | reserved_flag ))")',
    '    scanned_items=$((scanned_items + 1))',
    '    emit S "$scanned_items"',
    '    continue',
    '  fi',
    '',
    ...(!isCopy ? [
      '  if [[ -e "$dest_root" || -L "$dest_root" ]]; then',
      '    if [[ "$strategy" == "skip" ]]; then',
      '      item_src+=("$src"); item_dest+=("$dest_root"); item_type+=(skiproot); item_root+=("$root_idx"); item_flags+=(0)',
      '      scanned_items=$((scanned_items + 1))',
      '      emit S "$scanned_items"',
      '      continue',
      '    elif [[ -L "$dest_root" || ! -d "$dest_root" ]]; then',
      '      emit F "$src" "mv: cannot overwrite non-directory with directory: $dest_root"',
      '      continue',
      '    elif [[ -n "$(find "$dest_root" -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null)" ]]; then',
      '      emit F "$src" "mv: cannot move: Directory not empty"',
      '      continue',
      '    fi',
      '  fi',
    ] : []),
    '',
    '  : > "$err_file"',
    '  while IFS= read -r -d "" rel && IFS= read -r -d "" entry_kind; do',
    '    (( cancelled )) && abort_now',
    '    if [[ -z "$rel" ]]; then',
    '      s_path=$src',
    '      d_path=$dest_root',
    '    else',
    '      s_path="$src/$rel"',
    '      d_path="$dest_root/$rel"',
    '    fi',
    '    if [[ "$entry_kind" == "d" ]]; then',
    '      fl=$(( force_flag | remove_flag ))',
    '      if [[ -z "$rel" && "$reserved_flag" -ne 0 ]]; then fl=$(( fl | reserved_flag )); fi',
    '      item_src+=("$s_path"); item_dest+=("$d_path"); item_type+=(d); item_root+=("$root_idx"); item_flags+=("$fl")',
    '    elif [[ "$entry_kind" == "f" ]]; then',
    '      item_src+=("$s_path"); item_dest+=("$d_path"); item_type+=(f); item_root+=("$root_idx"); item_flags+=("$(( force_flag | remove_flag ))")',
    '    elif [[ "$entry_kind" == "l" ]]; then',
    '      item_src+=("$s_path"); item_dest+=("$d_path"); item_type+=(l); item_root+=("$root_idx"); item_flags+=("$(( force_flag | remove_flag ))")',
    '    else',
    '      item_src+=("$s_path"); item_dest+=("$d_path"); item_type+=(o); item_root+=("$root_idx"); item_flags+=("$(( force_flag | remove_flag ))")',
    '    fi',
    '    scanned_items=$((scanned_items + 1))',
    '    if (( scanned_items % 25 == 0 || SECONDS != last_scan_sec )); then',
    '      last_scan_sec=$SECONDS',
    '      emit S "$scanned_items"',
    '    fi',
    '  done < <(find -P -- "$src" -mindepth 0 -printf "%P\\0%y\\0" 2>"$err_file")',
    '  if [[ -s "$err_file" ]]; then',
    '    emit F "$src" "$(read_err_file)"',
    '    : > "$err_file"',
    '  fi',
    'done',
    '',
    'emit S "$scanned_items"',
    'emit T "$scanned_items"',
    '',
    'dir_meta_src=()',
    'dir_meta_dest=()',
    'remove_dirs=()',
    'root_dirty=()',
    'blocked_prefixes=()',
    'for idx in "${!root_src[@]}"; do root_dirty[$idx]=0; done',
    '',
    'is_blocked_dest() {',
    '  local candidate=$1 p',
    '  for p in "${blocked_prefixes[@]+"${blocked_prefixes[@]}"}"; do',
    '    if [[ "$candidate" == "$p" || "$candidate" == "$p/"* ]]; then return 0; fi',
    '  done',
    '  return 1',
    '}',
    '',
    'for idx in "${!item_src[@]}"; do',
    '  (( cancelled )) && abort_now',
    '  s=${item_src[$idx]}',
    '  d=${item_dest[$idx]}',
    '  t=${item_type[$idx]}',
    '  ridx=${item_root[$idx]}',
    '  fl=${item_flags[$idx]}',
    '  f_force=$(( (fl & 1) != 0 ? 1 : 0 ))',
    '  f_remove=$(( (fl & 2) != 0 ? 1 : 0 ))',
    '  f_reserved=$(( (fl & 4) != 0 ? 1 : 0 ))',
    '',
    '  if [[ "$t" == "noop" ]]; then',
    '    emit D',
    '    continue',
    '  fi',
    '  if [[ "$t" == "skiproot" ]]; then',
    '    emit K',
    '    root_dirty[$ridx]=1',
    '    continue',
    '  fi',
    '  if [[ "$t" == "fastmv" ]]; then',
    '    if [[ "$strategy" == "skip" ]] && [[ -e "$d" || -L "$d" ]]; then',
    '      emit K',
    '      continue',
    '    fi',
    '    emit A "$s"',
    '    mv_flag="-fT"',
    '    if [[ "$strategy" == "skip" ]]; then mv_flag="-nT"; fi',
    '    if ! mv $mv_flag -- "$s" "$d" 2>"$err_file"; then',
    '      emit F "$s" "$(read_err_file)"',
    '      continue',
    '    fi',
    '    if [[ "$mv_flag" == "-nT" && ( -e "$s" || -L "$s" ) ]]; then',
    '      emit K',
    '      continue',
    '    fi',
    '    emit D',
    '    continue',
    '  fi',
    '',
    '  if is_blocked_dest "$d"; then',
    '    emit F "$s" "Parent directory could not be prepared"',
    '    root_dirty[$ridx]=1',
    '    continue',
    '  fi',
    '',
    '  if [[ "$t" == "d" ]]; then',
    '    if (( f_reserved )); then',
    '      dir_meta_src+=("$s"); dir_meta_dest+=("$d")',
    '      if (( f_remove )); then remove_dirs+=("$ridx:$s"); fi',
    '      emit D',
    '      continue',
    '    fi',
    '    if [[ -L "$d" || ( -e "$d" && ! -d "$d" ) ]]; then',
    '      emit F "$s" "Destination exists and is not a directory: $d"',
    '      blocked_prefixes+=("$d")',
    '      root_dirty[$ridx]=1',
    '      continue',
    '    fi',
    '    if [[ ! -d "$d" ]]; then',
    '      if ! mkdir -p -- "$d" 2>"$err_file"; then',
    '        emit F "$s" "$(read_err_file)"',
    '        blocked_prefixes+=("$d")',
    '        root_dirty[$ridx]=1',
    '        continue',
    '      fi',
    '    fi',
    '    dir_meta_src+=("$s"); dir_meta_dest+=("$d")',
    '    if (( f_remove )); then remove_dirs+=("$ridx:$s"); fi',
    '    emit D',
    '    continue',
    '  fi',
    '',
    '  if [[ "$t" == "f" ]]; then',
    '    if (( f_reserved )); then active_reserved=$d; fi',
    '    COPY_OUTCOME=""',
    '    if ! copy_regular_file "$s" "$d" "$f_force" "$f_remove"; then',
    '      if (( f_reserved )); then rm -f -- "$d" 2>/dev/null || :; active_reserved=""; fi',
    '      root_dirty[$ridx]=1',
    '    elif [[ "$COPY_OUTCOME" == "skipped" ]]; then',
    '      root_dirty[$ridx]=1',
    '    fi',
    '    continue',
    '  fi',
    '',
    '  if [[ "$t" == "l" ]]; then',
    '    COPY_OUTCOME=""',
    '    if ! copy_symlink_entry "$s" "$d" "$f_force" "$f_remove"; then',
    '      root_dirty[$ridx]=1',
    '    elif [[ "$COPY_OUTCOME" == "skipped" ]]; then',
    '      root_dirty[$ridx]=1',
    '    fi',
    '    continue',
    '  fi',
    '',
    '  emit F "$s" "LINUX_NEXUS_DIAGNOSTIC:copyType: $s"',
    '  root_dirty[$ridx]=1',
    'done',
    '',
    'for (( idx=${#dir_meta_src[@]}-1; idx>=0; idx-- )); do',
    '  (( cancelled )) && abort_now',
    '  chmod --reference="${dir_meta_src[$idx]}" -- "${dir_meta_dest[$idx]}" 2>/dev/null || :',
    '  touch -r "${dir_meta_src[$idx]}" -- "${dir_meta_dest[$idx]}" 2>/dev/null || :',
    'done',
    '',
    'for (( idx=${#remove_dirs[@]}-1; idx>=0; idx-- )); do',
    '  (( cancelled )) && abort_now',
    '  entry=${remove_dirs[$idx]}',
    '  ridx=${entry%%:*}',
    '  dir_path=${entry#*:}',
    '  if (( root_dirty[$ridx] == 0 )); then',
    '    rmdir -- "$dir_path" 2>/dev/null || :',
    '  fi',
    'done',
  ].join('\n')
}

function buildExtractScript(format: RemoteArchiveFormat, strategy: OperationExecutionStrategy): string {
  const required = archiveCapabilities[format]
  if (format === 'zip') {
    const option = strategy === 'force' ? '-o' : strategy === 'skip' ? '-n' : '-u'
    return [
      'set -u',
      'archive=$1; output=$2',
      requireCapabilities(required),
      sharedRuntimePrelude,
      '[[ -f "$archive" ]] || { printf "Archive not found: %s\\n" "$archive" >&2; exit 1; }',
      'total_items=-1',
      'zip_summary=""',
      'while IFS= read -r _zl; do zip_summary=$_zl; done < <(unzip -l -- "$archive" 2>/dev/null || :)',
      'if [[ "$zip_summary" =~ ^[[:space:]]*[0-9]+[[:space:]]+([0-9]+)[[:space:]]+file ]]; then',
      '  total_items=${BASH_REMATCH[1]}',
      'fi',
      'mkdir -p -- "$output"',
      'err_file=$(make_temp_file "$output" "lnx-zip-err")',
      'rc_file=$(make_temp_file "$output" "lnx-zip-rc")',
      'emit T "$total_items"',
      'exec 4< <( (unzip ' + option + ' -- "$archive" -d "$output" 2>"$err_file"; printf "%s" "$?" > "$rc_file") )',
      'active_pid=$!',
      'stdout_err=""',
      'has_current=0',
      'while IFS= read -r -u 4 line; do',
      '  (( cancelled )) && abort_now',
      '  if [[ "$line" =~ ^[[:space:]]*(inflating|extracting|creating|linking):[[:space:]]+(.+)$ ]]; then',
      '    rel=${BASH_REMATCH[2]}',
      '    rel=${rel%"${rel##*[![:space:]]}"}',
      '    if (( has_current )); then emit D; fi',
      '    emit A "$rel"',
      '    has_current=1',
      '  elif [[ "$line" != Archive:* && -n "$line" ]]; then',
      '    stdout_err+="${line}"$\'\\n\'',
      '  fi',
      'done',
      'exec 4<&-',
      'wait "$active_pid" 2>/dev/null || :',
      'active_pid=""',
      '(( cancelled )) && abort_now',
      'if (( has_current )); then emit D; fi',
      'exit_code=$(<"$rc_file")',
      'exit_code=${exit_code:-1}',
      'if [[ -s "$err_file" ]]; then cat "$err_file" >&2; fi',
      'if [[ -n "$stdout_err" ]]; then printf "%s" "$stdout_err" >&2; fi',
      'exit "$exit_code"',
    ].join('\n')
  }

  const policy = strategy === 'force' ? '--overwrite'
    : strategy === 'skip' ? '--skip-old-files'
      : '--keep-newer-files'
  const unpack = format === 'tar'
    ? `tar --no-same-owner --no-same-permissions ${policy} -xvf "$archive" -C "$output"`
    : format === 'tar-gz'
      ? `tar --no-same-owner --no-same-permissions ${policy} -xzvf "$archive" -C "$output"`
      : format === 'tar-bz2'
        ? `tar --no-same-owner --no-same-permissions ${policy} -xjvf "$archive" -C "$output"`
        : format === 'tar-xz'
          ? `tar --no-same-owner --no-same-permissions ${policy} -xJvf "$archive" -C "$output"`
          : `zstd -dc -- "$archive" | tar --no-same-owner --no-same-permissions ${policy} -xvf - -C "$output"`

  return [
    'set -u',
    'archive=$1; output=$2',
    requireCapabilities(required),
    sharedRuntimePrelude,
    '[[ -f "$archive" ]] || { printf "Archive not found: %s\\n" "$archive" >&2; exit 1; }',
    'mkdir -p -- "$output"',
    'err_file=$(make_temp_file "$output" "lnx-tar-err")',
    'rc_file=$(make_temp_file "$output" "lnx-tar-rc")',
    'emit T -1',
    `exec 4< <( (set -o pipefail; ${unpack}) 2>"$err_file"; printf "%s" "$?" > "$rc_file" )`,
    'active_pid=$!',
    'has_current=0',
    'while IFS= read -r -u 4 entry; do',
    '  (( cancelled )) && abort_now',
    '  if (( has_current )); then emit D; fi',
    '  emit A "$output/${entry#./}"',
    '  has_current=1',
    'done',
    'exec 4<&-',
    'wait "$active_pid" 2>/dev/null || :',
    'active_pid=""',
    '(( cancelled )) && abort_now',
    'if (( has_current )); then emit D; fi',
    'exit_code=$(<"$rc_file")',
    'exit_code=${exit_code:-1}',
    'if [[ -s "$err_file" ]]; then cat "$err_file" >&2; fi',
    'exit "$exit_code"',
  ].join('\n')
}

function buildOperationCommandParts(intent: ValidatedOperationRequest): { script: string; args: string[] } {
  if (intent.operation !== 'extract') {
    return {
      script: buildCopyOrMoveScript(intent.operation, intent.strategy),
      args: [intent.targetDirectory, ...intent.sourcePaths],
    }
  }
  if (!intent.archivePath || !intent.outputDirectory) {
    throw new LocalizedError(msg('errors.extractionParametersAreMissingTheDestinationPath'))
  }
  const format = archiveFormatForName(intent.archivePath)
  if (!format) throw new LocalizedError(msg('errors.unsupportedArchiveFormat'))
  return {
    script: buildExtractScript(format, intent.strategy),
    args: [intent.archivePath, intent.outputDirectory],
  }
}

export function buildOperationCommand(intent: ValidatedOperationRequest): string {
  const parts = buildOperationCommandParts(intent)
  return buildRemoteCommand(parts.script, parts.args)
}

const frameArity: Record<string, number> = {
  S: 2,
  T: 2,
  A: 2,
  D: 1,
  K: 1,
  F: 3,
}

function parseIntField(raw: string): number {
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) ? parsed : -1
}

function createProgressParser(handle: FileTaskHandle) {
  let pending = Buffer.alloc(0)
  const fields: string[] = []
  let skippedItems = 0
  const failures: FileTaskFailure[] = []

  let currentPath: string | undefined

  const dispatch = (record: string[]) => {
    const tag = record[0]
    if (tag === 'S') {
      handle.setScanning(Math.max(0, parseIntField(record[1])))
    } else if (tag === 'T') {
      const rawItems = parseIntField(record[1])
      handle.setTotalItems(rawItems < 0 ? null : rawItems)
    } else if (tag === 'A') {
      if (currentPath !== undefined) handle.cancelItem(currentPath)
      currentPath = record[1]
      handle.startItem(currentPath, posix.basename(currentPath) || currentPath)
    } else if (tag === 'D') {
      handle.completeItem(currentPath)
      currentPath = undefined
    } else if (tag === 'K') {
      skippedItems += 1
      handle.completeItem(currentPath, { skipped: true })
      currentPath = undefined
    } else if (tag === 'F') {
      const itemPath = record[1]
      const message = diagnosticMessage(record[2].trim())
      failures.push({ path: itemPath, message })
      handle.failItem(itemPath, message)
      if (currentPath === itemPath) currentPath = undefined
    }
  }

  return {
    push(chunk: Buffer) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk)
      let zero = pending.indexOf(0)
      while (zero >= 0) {
        fields.push(pending.subarray(0, zero).toString('utf8'))
        pending = pending.subarray(zero + 1)
        const expected = frameArity[fields[0]]
        if (!expected) {
          fields.shift()
        } else if (fields.length === expected) {
          const record = fields.splice(0, expected)
          dispatch(record)
        }
        zero = pending.indexOf(0)
      }
    },
    get skippedItems() { return skippedItems },
    get failures() { return failures },
  }
}

function taskTitle(intent: ValidatedOperationRequest): MessageValue {
  if (intent.operation === 'extract' && intent.archivePath) {
    return posix.basename(intent.archivePath) || intent.archivePath
  }
  const first = posix.basename(intent.sourcePaths[0]) || intent.sourcePaths[0]
  if (intent.sourcePaths.length === 1) return first
  return msg('tasks.multipleItemsTitle', { name: first, count: intent.sourcePaths.length })
}

function commonSourceDirectory(paths: string[]): string | undefined {
  if (paths.length === 0) return undefined
  const firstParent = posix.dirname(paths[0])
  return paths.every((candidate) => posix.dirname(candidate) === firstParent) ? firstParent : undefined
}

/**
 * Queues and executes a remote copy, move, or extraction operation with real-time item-count progress.
 * @param value Operation request parameters from the renderer.
 * @returns The final execution summary once finished or cancelled.
 */
export function executeRemoteOperation(value: OperationExecutionRequest): Promise<OperationExecutionResult> {
  const intent = validateRequest(value)
  const session = filesSession(intent.sessionId)
  const format = intent.archivePath ? archiveFormatForName(intent.archivePath) : undefined
  const command = buildOperationCommand(intent)
  const destinationDirectory = intent.outputDirectory ?? intent.targetDirectory
  const sourcePaths = intent.archivePath ? [intent.archivePath] : intent.sourcePaths

  const execution = runFileTask<OperationExecutionResult>(
    {
      id: intent.requestId,
      kind: intent.operation,
      queue: 'remote',
      profileId: session.profileId,
      sessionId: session.sessionId,
      title: taskTitle(intent),
      strategy: intent.strategy,
      sourceDirectory: commonSourceDirectory(sourcePaths),
      sourcePaths,
      targetDirectory: destinationDirectory,
    },
    async (handle, signal) => {
      const parser = createProgressParser(handle)
      try {
        await executeRemoteCommand(session.commands, command, {
          signal,
          timeoutMs: 86_400_000,
          collectStdout: false,
          keepStdinOpen: true,
          closeStdinOnCancel: true,
          managedTermination: true,
          onStdout: (chunk) => parser.push(chunk),
        })
      } catch (error) {
        if (signal.aborted) {
          const cancelUncertain = error instanceof RemoteTerminationError
            ? error.remoteState === 'unknown'
            : true
          return {
            status: 'cancelled',
            cancelUncertain,
            value: {
              status: 'cancelled',
              requestId: intent.requestId,
              operation: intent.operation,
              cancelUncertain,
            },
          }
        }
        const required = intent.operation === 'extract' && format
          ? archiveCapabilities[format]
          : intent.operation === 'copy' || intent.operation === 'move'
            ? fileCapabilities[intent.operation]
            : []
        const report = operationCapabilityReport(error, required)
        if (report) {
          throw new DependencyRequiredError(offerFileDependencies(session.sessionId, session.commands, intent.operation, required, report))
        }
        // UnZip exit 1 can also mean skipped files; accept only this exact compatibility warning.
        if (intent.operation === 'extract' && format === 'zip'
          && error instanceof RemoteCommandError && error.exitCode === 1
          && error.stderr.trim().replace(/^warning:[ \t]+/, 'warning: ')
            === `warning: ${intent.archivePath} appears to use backslashes as path separators`) {
          return {
            status: 'completed',
            value: {
              status: 'completed',
              requestId: intent.requestId,
              operation: intent.operation,
              skippedItems: parser.skippedItems,
            },
          }
        }
        throw error
      }

      if (parser.failures.length > 0) {
        return {
          status: 'completed-with-errors',
          failures: parser.failures,
          value: {
            status: 'completed-with-errors',
            requestId: intent.requestId,
            operation: intent.operation,
            skippedItems: parser.skippedItems,
            failures: parser.failures,
          },
        }
      }

      return {
        status: 'completed',
        value: {
          status: 'completed',
          requestId: intent.requestId,
          operation: intent.operation,
          skippedItems: parser.skippedItems,
        },
      }
    },
    () => ({
      status: 'cancelled',
      requestId: intent.requestId,
      operation: intent.operation,
      cancelUncertain: false,
    }),
  )

  return session.commands.track(execution)
}
