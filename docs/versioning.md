# App releases and deployed versions

**Last updated:** 2026-12-19 16:04

How to tell which build is running, when to cut a release, and how to build an image from an exact ref. See the [deployment runbook](deployment.md#deploy-an-update) for deploy and rollback.

## Read the version

Look in the footer of the sign-in page, participant pages, or organizer workspace for `Wersja` / `Version`. The page reads it once per load, so reload after a deploy or rollback. The projector, print sheets and vouchers do not show it.

| Example | Meaning |
| --- | --- |
| `v0.1.0 · 3e6933a8eb6a` | Official release and the short commit it was built from |
| `git-3e6933a8eb6a` | Clean build from a commit without an official release tag |
| `git-3e6933a8eb6a+dirty` | Local run with uncommitted app changes; a tagged local run can also show `+dirty` |
| `Wersja niedostępna` / `Version unavailable` | The UI could not read the version, or a local run has no reliable Git metadata |

For exact identification, query the running service's unauthenticated endpoint:

```sh
curl -fsS https://auction.example.org/api/version
```

The response contains the full `commit`, `tag` (or `null`), and `dirty`. A production response must have a commit and `dirty: false`; `tag: null` is normal for an untagged deploy. A `404` can mean the running image predates the feature. After fetching tags, use `git show <full-commit-sha>` to inspect the exact source. The SHA does not identify imported lots, database contents, or runtime config. If you need to distinguish two image builds from the same commit, use the Docker image ID. The server also logs the identity at startup (`[auction] version=v0.1.0 · 3e6933a8eb6a commit=<full sha> tag=v0.1.0 dirty=false`) and includes `version=` in the `app.started` alert.

## Decide when to release

Create a tag for a tested commit you want to name as an official release. Do not tag every merge, deploy, or rehearsal. Start at `v0.1.0` if no release tags exist. Follow `vMAJOR.MINOR.PATCH`: bump patch for compatible fixes, minor for compatible features, and major for intended breaking changes. Use one annotated release tag per commit; don't move, reuse, or delete a published tag to retarget a release. Fix mistakes in a new commit and create a new tag.

From the repository root, after checking that the committed `HEAD` is the exact reviewed and tested source you intend to release:

```sh
git status --short -- app/
git log -1 --oneline HEAD
git tag -a v0.1.0 HEAD -m "Release v0.1.0"
git show --no-patch v0.1.0
```

Stop before tagging if you tested uncommitted edits; commit and retest them first. If you later use a shared remote, fetch tags before choosing a version, and publish the tag only after the release commit is available on the remote. Publishing a tag does not deploy it.

## Build, deploy, and verify

1. Follow the [deployment runbook](deployment.md) for the backup, retaining the current image for rollback, and replacing the container. Fetch tags before building so a tagged commit isn't misclassified as untagged.
2. From the repository root, build by explicit ref: `bash app/deploy/build-image.sh v0.1.0` for an official release, or `bash app/deploy/build-image.sh <full-commit-sha>` for a tested, committed hotfix or rehearsal. The command only builds the image. Keep its printed full commit and tag alongside the deployment record.

   The script resolves the ref once to a full SHA and archives exactly that commit's `app/`, regardless of local edits. It uses the configured Docker client and bakes the SHA and any matching annotated release tag into `/app/build-info.json`. Invalid refs, lightweight or ambiguous release tags, and Docker build failures are errors. Use `--image <name:tag>` to build without replacing the local `auction-app:latest` tag. A plain `docker build` without the build arguments fails because the Dockerfile requires the commit SHA.
3. After replacing the container, check `/api/health` and compare the live `/api/version` full SHA and tag to the build output. Reload the UI and check the matching short label. An OK health check does **not** prove you deployed the intended version.
4. On rollback, use the prior image, not a rebuild of today's checkout. Compare its reported identity to the one recorded before deploy. Follow the [rollback instructions](deployment.md#rollback) if schema changes are involved.

## Local runs

Outside an image the server asks Git once at startup, in the `app/` directory of the checkout it runs from. It does not use the current directory. A tag counts only if it is an annotated `vX.Y.Z` tag at exactly `HEAD`. If Git is missing, the directory is not a checkout, or `app/` is not tracked by the enclosing repository, the label shows unavailable and the API returns all `null`. A release-tag problem has the same result and logs a `[auction] version:` warning. Production (`NODE_ENV=production`) refuses to start without the baked manifest. A stray `app/build-info.json` (ignored by Git) would override Git in a local run; delete it if you created one by hand.

Only committed files from the selected ref go into the image. A dirty local run reflects staged, unstaged, and untracked non-ignored changes under `app/` at server start; ignored files and edits outside `app/` do not count. Restart the local server to refresh that snapshot. `+dirty` does not identify the contents of those edits, and a production image must never report it.
