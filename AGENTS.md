# Agent instructions

**Last updated:** 2026-12-19 16:05

The app is self-contained in [app/](app/). Run `npm run typecheck` and the relevant tests from there. Use fictional test data and the local outbox; do not add event bundles, production data or credentials to this repository.

## Agent workspace

`.cognitron/` contains optional private agent notes. It is excluded from product Git and has its own Git repository. If present, read `.cognitron/README.md` before non-trivial work. The app must work without it. Before restoring it in another clone, add `/.cognitron/` to that clone's Git exclude file and verify with `git check-ignore -v .cognitron/`.
