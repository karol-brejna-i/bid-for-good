# Charity auction app

**Last updated:** 2026-12-19 17:10

A standalone, bilingual charity auction app for online bidding, stage and paper handoff, results, settlement, and reporting. Requires Node.js 24 or newer. The local demo uses fictional lots and a test outbox; it does not take payments or send real email.

```sh
cd app
npm ci
npm run reset
npm start
```

Open <http://127.0.0.1:8130>. Sign in as `auction-test-b01@example.com` to bid or `auction-test-o01@example.com` to organize. Get the sign-in code from <http://127.0.0.1:8130/dev/outbox>. The demo bidding window stays open for three hours after a reset. Stop the server before resetting a local database.

- [Local quick start](docs/local-quickstart.md)
- [Architecture](docs/architecture.md) and [API contracts](docs/api.md)
- [Organizer runbook](docs/organizer-runbook.md)
- [Deployment, configuration, and catalog import](docs/deployment.md)
- [Build identity and releases](docs/versioning.md)

Run `npm run typecheck` and `npm test` from `app/`. For browser tests, run `npx playwright install chromium` once if needed, then `npm run test:e2e`.

## Provenance

Extracted from `bid-app-design` at `811a4fd48cd97b0c93e51f469f1cd663f9a1e7e6` (`main`). The original repository holds the development history and event archive. This project does not need access to it.

## License

This project is licensed under the [Apache License 2.0](LICENSE). The bundled [Inter](app/public/assets/fonts/Inter-OFL.txt) and [Instrument Serif](app/public/assets/fonts/InstrumentSerif-OFL.txt) fonts remain under their respective SIL Open Font Licenses.
