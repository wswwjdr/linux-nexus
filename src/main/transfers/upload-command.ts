import { receiveStagedFile } from '../staged-write'

/**
 * Builds the remote atomic-overwrite upload script.
 * Uploads always write to a private `.name.uploading` staging directory, verify SHA-256,
 * preserve existing file permissions/ACLs and local mtime, and atomically publish with `mv -fT`.
 */
export function buildUploadCommand(): string {
  return `set -eu
destination=$1
directory=$(dirname -- "$destination")
name=$(basename -- "$destination")
staging=$directory/.$name.uploading
mkdir -m 700 -- "$staging"
temporary=$staging/content
trap 'rm -f -- "$temporary"; rmdir -- "$staging"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
# The private directory protects incomplete bytes while normal file creation
# inherits the destination directory's default ACL and respects the remote umask.
${receiveStagedFile('$3')}
if [[ -f "$destination" && ! -L "$destination" ]]; then
  cp --attributes-only --preserve=mode -- "$destination" "$temporary"
fi
touch -d "@$2" -- "$temporary"
mv -fT -- "$temporary" "$destination"
`
}
