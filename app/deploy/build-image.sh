#!/usr/bin/env bash
# Build the app image from an exact committed ref (never the worktree, never HEAD implicitly).
# Usage: bash app/deploy/build-image.sh [--local] [--image <name:tag>] <git-ref>
# --image defaults to auction-app:latest; use another name for rehearsals.
set -euo pipefail

usage() { echo "usage: $0 [--local] [--image <name:tag>] <git-ref>" >&2; exit 2; }
image_name=auction-app:latest
while [ "$#" -gt 1 ]; do
  case "$1" in
    --local) shift ;;
    --image) [ "$#" -ge 3 ] || usage; image_name=$2; shift 2 ;;
    *) usage ;;
  esac
done
[ "$#" -eq 1 ] || usage
if ! [[ "$image_name" =~ ^[a-z0-9][a-z0-9._/-]*(:[A-Za-z0-9._-]+)?$ ]]; then echo "error: invalid image name: $image_name" >&2; exit 2; fi
ref=$1

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)

commit=$(git -C "$root" rev-parse --verify --quiet --end-of-options "${ref}^{commit}") || { echo "error: '$ref' is not a valid commit-ish" >&2; exit 1; }
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then echo "error: resolved commit is not a 40-hex SHA: $commit" >&2; exit 1; fi
git -C "$root" cat-file -e "$commit:app/Dockerfile" 2>/dev/null || { echo "error: $commit has no app/Dockerfile" >&2; exit 1; }

# Release tag discovery: annotated vMAJOR.MINOR.PATCH tags pointing exactly at this commit.
tag=""
release_re='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
found=()
while IFS= read -r name; do
  if [[ "$name" =~ $release_re ]]; then found+=("$name"); fi
done < <(git -C "$root" tag --points-at "$commit")
if [ "${#found[@]}" -gt 1 ]; then echo "error: multiple release tags at $commit: ${found[*]}" >&2; exit 1; fi
if [ "${#found[@]}" -eq 1 ]; then
  tag=${found[0]}
  kind=$(git -C "$root" cat-file -t "refs/tags/$tag")
  if [ "$kind" != "tag" ]; then echo "error: release tag $tag is lightweight; release tags must be annotated" >&2; exit 1; fi
fi

image=$(git -C "$root" archive --format=tar "$commit:app" | "${DOCKER:-docker}" build -q -t "$image_name" --build-arg APP_COMMIT="$commit" --build-arg APP_TAG="$tag" -)

echo "Built $image_name"
echo "commit: $commit"
echo "tag: ${tag:-none}"
echo "image: $image"
if [ -z "$tag" ]; then echo "hint: if this commit should be a release, create or fetch its annotated tag and rebuild." >&2; fi
