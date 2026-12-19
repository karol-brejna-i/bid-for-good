// Build identity: which Git commit (and official tag, if any) this server was built from.
// Production images carry a baked manifest; local runs ask Git once at startup.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface BuildIdentity { tag: string | null; commit: string | null; dirty: boolean | null }
export const UNKNOWN_IDENTITY: BuildIdentity = Object.freeze({ tag: null, commit: null, dirty: null });

export const RELEASE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const SHA_RE = /^[0-9a-f]{40}$/;
export const MANIFEST_PATH = join(import.meta.dirname, '..', 'build-info.json');

interface Logger { info(...a: unknown[]): void; warn(...a: unknown[]): void }

export function parseManifest(text: string): BuildIdentity {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error('Build manifest is not valid JSON'); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Build manifest must be a JSON object');
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'commit,dirty,tag') throw new Error('Build manifest must have exactly the keys tag, commit, dirty');
  if (typeof o.commit !== 'string' || !SHA_RE.test(o.commit)) throw new Error('Build manifest commit must be a lowercase 40-character SHA');
  if (o.tag !== null && (typeof o.tag !== 'string' || !RELEASE_TAG_RE.test(o.tag))) throw new Error('Build manifest tag must be null or a release tag like v1.2.3');
  if (o.dirty !== false) throw new Error('Build manifest dirty must be false');
  return { tag: o.tag as string | null, commit: o.commit, dirty: false };
}

class ReleaseTagError extends Error {}

export function identityFromGit(appDir: string, log: Logger = console): BuildIdentity {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  const git = (...args: string[]) => execFileSync('git', ['-C', appDir, ...args], { stdio: 'pipe', encoding: 'utf8', env }).trim();
  try {
    try { git('rev-parse', '--git-dir'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') { log.info('[auction] version: git not available'); return UNKNOWN_IDENTITY; }
      log.info('[auction] version: not a git checkout'); return UNKNOWN_IDENTITY;
    }
    try { git('ls-files', '--error-unmatch', '--', 'package.json'); } catch {
      log.info('[auction] version: app directory is not tracked by the enclosing repository'); return UNKNOWN_IDENTITY;
    }
    let commit: string;
    try { commit = git('rev-parse', '--verify', 'HEAD^{commit}').toLowerCase(); } catch {
      log.info('[auction] version: repository has no commits'); return UNKNOWN_IDENTITY;
    }
    if (!SHA_RE.test(commit)) throw new Error('unexpected HEAD value');
    const names = git('tag', '--points-at', 'HEAD').split('\n').map((s) => s.trim()).filter((n) => RELEASE_TAG_RE.test(n));
    if (names.length > 1) throw new ReleaseTagError('multiple release tags on HEAD: ' + names.join(', '));
    if (names.length === 1 && git('cat-file', '-t', 'refs/tags/' + names[0]) !== 'tag') throw new ReleaseTagError('release tag ' + names[0] + ' is not annotated');
    const dirty = git('status', '--porcelain', '--untracked-files=all', '--', '.').length > 0;
    return { tag: names[0] ?? null, commit, dirty };
  } catch (e) {
    log.warn('[auction] version: ' + (e as Error).message.split('\n')[0] + '; reporting unavailable');
    return UNKNOWN_IDENTITY;
  }
}

export function resolveBuildIdentity(opts: { env: 'development' | 'test' | 'production'; manifestPath?: string; appDir?: string; log?: Logger }): BuildIdentity {
  const path = opts.manifestPath ?? MANIFEST_PATH;
  if (existsSync(path)) return parseManifest(readFileSync(path, 'utf8'));
  if (opts.env === 'production') throw new Error(`Build identity missing: ${path} not found. Production images must be built with app/deploy/build-image.sh <git-ref>.`);
  return identityFromGit(opts.appDir ?? join(import.meta.dirname, '..'), opts.log ?? console);
}

export function formatIdentity(id: BuildIdentity): string {
  if (!id.commit) return 'unknown';
  const short = id.commit.slice(0, 12);
  return (id.tag ? `${id.tag} · ${short}` : `git-${short}`) + (id.dirty === true ? '+dirty' : '');
}
