# Deployment and operations

**Last updated:** 2026-12-19 16:25

The app runs as one Node.js process with SQLite. Use a single container with a persistent volume at `/data` and an HTTPS reverse proxy. Do not mount the database from multiple hosts. For build and release metadata, see [versioning](versioning.md).

## Configure a deployment

Use a private runtime environment file outside Git. The [local example](../app/.env.example) is not a production configuration.

- Set `PUBLIC_BASE_URL` to the public HTTPS origin and `ALLOWED_EMAIL_DOMAIN` to the exact sign-in domain. Set `BOOTSTRAP_ORGANIZERS` to at least two approved addresses at that domain; those accounts get their roles on their first sign-in.
- Set `ONLINE_OPENS_AT`, `ONLINE_CANTEEN_CLOSES_AT`, and `ONLINE_CLOSES_AT` to ISO 8601 timestamps with offsets. Opening must precede both closes; the canteen close may equal the online-only close. These values initialize a fresh database. Use the organizer UI for later schedule changes.
- Set `BENEVITY_URL` to the approved donation profile and optionally `CHARITY_SHORT_URL` to the approved short link. The default URL is a demo placeholder. To enable the optional Polish bank transfer fallback, set `TRANSFER_ACCOUNT`, `TRANSFER_RECIPIENT`, and an approved `TRANSFER_TITLE_PREFIX`. Verify the account and scan a test QR before launch.
- Set `MAIL_TRANSPORT=smtp`, `SMTP_URL`, `MAIL_FROM`, and `DEV_TOOLS=false`. Configure the SMTP fallback and primary quota if applicable. Optional OIDC and Telegram settings are documented in the [config schema](../app/src/config.ts).

## Build and start

From the repository root:

```sh
bash app/deploy/build-image.sh HEAD
docker volume create auction-data
docker run -d --name auction-app --restart unless-stopped \
  --env-file /path/to/private/auction.env \
  -v auction-data:/data -p 127.0.0.1:8080:8080 auction-app:latest
```

Point the HTTPS reverse proxy at port 8080. Verify `/api/health`, `/api/version`, a sign-in via the approved mail relay, and both organizer accounts before opening the auction.

## Deploy an update

Run a backup first. Keep the existing image ID and record the running `/api/version`. Build from the intended commit or annotated tag, then replace the container with the same private runtime settings, port binding, and data volume. Check `/api/health` and compare `/api/version` with the build output.

## Import the event catalog

Keep the event bundle outside this repository. It contains `fixtures.json` and optionally a `lots/` directory for images. Use the shape of the [demo fixtures](../app/seed/fixtures.json) for reference, with real bilingual titles, descriptions, fulfillment terms, categories, and rules. The `cause` may include the name, bilingual summaries, an HTTPS `website`, and registry strings `krs`, `nip`, and `regon`. If an import includes images, put them in the bundle under `lots/` and use the same relative paths in the lot records.

With the private bundle mounted read-only in the container at `/import`, run:

```sh
docker exec auction-app node scripts/bootstrap.ts /import --dry-run
docker exec auction-app node scripts/bootstrap.ts /import
```

Review warnings before importing. Use `npm run import-lots -- /path/to/bundle --dry-run` to preview subsequent updates from an authorized local checkout with the right configuration. An import does not delete absent lots. It does not load or change the demo fixture, create users, or replace an existing bidding schedule. Never use the demo `reset` or `seed` commands on production.

## Back up and restore

Use `docker exec auction-app node scripts/backup.ts` for an online backup and integrity check. Record the path it prints, copy the database backup and `/data/uploads` to separate protected storage, and test a restore on a disposable copy. The [backup cron example](../app/deploy/backup-cron.sh) can be adapted to a host; the [health probe](../app/deploy/watch-public.sh) takes an explicit `WATCH_URL` and private Healthchecks configuration.

For a restore, stop all app processes that use the volume. Preserve the damaged database and its sidecars separately. Restore the checked backup to the configured database path and restore the matching uploads. Ensure stale WAL and shared-memory sidecars are not left next to the restored database. Start the app and verify lot, bid and result counts before reopening access.

## Rollback

Recreate the container with the previously recorded image ID. If a schema change is incompatible with that image, restore the pre-deploy backup with the procedure above. Reconcile changes made since that backup from the organizer's records. Check `/api/health` and `/api/version` again.
