import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identityFromGit, parseManifest, resolveBuildIdentity, formatIdentity, UNKNOWN_IDENTITY } from '../../src/version.ts';

const tmp = mkdtempSync(join(tmpdir(), 'ver-test-'));
const home = join(tmp, 'home'); mkdirSync(home);
const genv = { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } as Record<string, string>;
for (const k of Object.keys(genv)) if (k.startsWith('GIT_') && !['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'].includes(k)) delete genv[k];
function git(cwd: string, ...a: string[]) {
  return execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false', ...a], { cwd, env: genv, encoding: 'utf8', stdio: 'pipe' }).trim();
}
let n = 0;
function mkRepo() {
  const repo = join(tmp, 'r' + n++);
  mkdirSync(join(repo, 'app'), { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'app/package.json'), '{}\n');
  writeFileSync(join(repo, 'app/.gitignore'), 'ignored.txt\n');
  writeFileSync(join(repo, 'notes.md'), 'n\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'init');
  return { repo, app: join(repo, 'app') };
}
function commitMore(repo: string) { writeFileSync(join(repo, 'app/x.txt'), String(Math.random())); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'more'); }
function logger() { const warns: unknown[][] = []; return { warns, info() {}, warn(...a: unknown[]) { warns.push(a); } }; }
// identityFromGit strips GIT_* itself but inherits HOME etc.; make the global config inert.
process.env.GIT_CONFIG_NOSYSTEM = '1'; process.env.HOME = home;

test.after(() => rmSync(tmp, { recursive: true, force: true }));

test('exact annotated tag: tag + clean', () => {
  const { repo, app } = mkRepo();
  git(repo, 'tag', '-a', 'v1.2.3', '-m', 'rel');
  const sha = git(repo, 'rev-parse', 'HEAD');
  assert.deepEqual(identityFromGit(app, logger()), { tag: 'v1.2.3', commit: sha, dirty: false });
});

test('untagged child commit does not inherit ancestor tag', () => {
  const { repo, app } = mkRepo();
  git(repo, 'tag', '-a', 'v1.2.3', '-m', 'rel');
  commitMore(repo);
  const id = identityFromGit(app, logger());
  assert.equal(id.tag, null); assert.equal(id.dirty, false); assert.equal(id.commit, git(repo, 'rev-parse', 'HEAD'));
});

test('non-release tag names are ignored', () => {
  const { repo, app } = mkRepo();
  for (const t of ['v1.0', 'v01.0.0', 'release-1']) git(repo, 'tag', '-a', t, '-m', 'x');
  git(repo, 'tag', 'v1.2.3-rc1');
  const l = logger();
  assert.equal(identityFromGit(app, l).tag, null);
  assert.equal(l.warns.length, 0);
});

test('lightweight release tag: unknown + warning', () => {
  const { repo, app } = mkRepo();
  git(repo, 'tag', 'v1.2.3');
  const l = logger();
  assert.deepEqual(identityFromGit(app, l), UNKNOWN_IDENTITY);
  assert.equal(l.warns.length, 1);
});

test('two release tags: unknown + warning', () => {
  const { repo, app } = mkRepo();
  git(repo, 'tag', '-a', 'v1.2.3', '-m', 'a'); git(repo, 'tag', '-a', 'v1.2.4', '-m', 'b');
  const l = logger();
  assert.deepEqual(identityFromGit(app, l), UNKNOWN_IDENTITY);
  assert.equal(l.warns.length, 1);
});

test('dirty: staged, unstaged, untracked each count', () => {
  const a = mkRepo();
  writeFileSync(join(a.app, 'package.json'), '{"a":1}\n'); git(a.repo, 'add', 'app/package.json');
  assert.equal(identityFromGit(a.app, logger()).dirty, true);
  const b = mkRepo();
  writeFileSync(join(b.app, 'package.json'), '{"b":1}\n');
  assert.equal(identityFromGit(b.app, logger()).dirty, true);
  const c = mkRepo();
  writeFileSync(join(c.app, 'new.txt'), 'x');
  assert.equal(identityFromGit(c.app, logger()).dirty, true);
});

test('ignored file under app/ and edits outside app/ are not dirty', () => {
  const { repo, app } = mkRepo();
  writeFileSync(join(app, 'ignored.txt'), 'x');
  writeFileSync(join(repo, 'notes.md'), 'changed\n');
  writeFileSync(join(repo, 'untracked-outside.txt'), 'x');
  assert.equal(identityFromGit(app, logger()).dirty, false);
});

test('app dir untracked inside an unrelated repo: unknown', () => {
  const { repo } = mkRepo();
  const d = join(repo, 'other'); mkdirSync(d); writeFileSync(join(d, 'package.json'), '{}');
  assert.deepEqual(identityFromGit(d, logger()), UNKNOWN_IDENTITY);
});

test('non-repo dir: unknown', () => {
  const d = join(tmp, 'plain'); mkdirSync(d); writeFileSync(join(d, 'package.json'), '{}');
  assert.deepEqual(identityFromGit(d, logger()), UNKNOWN_IDENTITY);
});

const SHA = 'a'.repeat(40);
test('parseManifest valid', () => {
  assert.deepEqual(parseManifest(JSON.stringify({ tag: 'v0.1.0', commit: SHA, dirty: false })), { tag: 'v0.1.0', commit: SHA, dirty: false });
  assert.deepEqual(parseManifest(JSON.stringify({ tag: null, commit: SHA, dirty: false })), { tag: null, commit: SHA, dirty: false });
});
test('parseManifest invalid', () => {
  const bad = [
    { tag: null, commit: 'g'.repeat(40), dirty: false },
    { tag: null, commit: 'A'.repeat(40), dirty: false },
    { tag: null, commit: 'abc1234', dirty: false },
    { tag: 'v1.0', commit: SHA, dirty: false },
    { tag: null, commit: SHA, dirty: true },
    { tag: null, commit: SHA, dirty: false, extra: 1 },
    { tag: null, commit: SHA },
  ];
  for (const b of bad) assert.throws(() => parseManifest(JSON.stringify(b)), Error, JSON.stringify(b));
  assert.throws(() => parseManifest('not json'));
  assert.throws(() => parseManifest('[]'));
});

test('resolveBuildIdentity', () => {
  const dir = join(tmp, 'mf'); mkdirSync(dir);
  const missing = join(dir, 'none.json');
  assert.throws(() => resolveBuildIdentity({ env: 'production', manifestPath: missing }), /Build identity missing/);
  const mf = join(dir, 'build-info.json');
  writeFileSync(mf, JSON.stringify({ tag: 'v2.0.0', commit: SHA, dirty: false }));
  const { app } = mkRepo();
  assert.equal(resolveBuildIdentity({ env: 'test', manifestPath: mf, appDir: app, log: logger() }).commit, SHA);
  assert.equal(resolveBuildIdentity({ env: 'production', manifestPath: mf }).tag, 'v2.0.0');
  writeFileSync(mf, '{bad');
  assert.throws(() => resolveBuildIdentity({ env: 'test', manifestPath: mf, appDir: app }));
  const r = resolveBuildIdentity({ env: 'test', manifestPath: missing, appDir: app, log: logger() });
  assert.equal(r.commit, execFileSync('git', ['-C', app, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: genv }).trim());
});

test('formatIdentity', () => {
  const c = '3e6933a8eb6a0123456789abcdef0123456789ab';
  assert.equal(formatIdentity({ tag: 'v0.1.0', commit: c, dirty: false }), 'v0.1.0 · 3e6933a8eb6a');
  assert.equal(formatIdentity({ tag: null, commit: c, dirty: false }), 'git-3e6933a8eb6a');
  assert.equal(formatIdentity({ tag: null, commit: c, dirty: true }), 'git-3e6933a8eb6a+dirty');
  assert.equal(formatIdentity({ tag: 'v0.1.0', commit: c, dirty: true }), 'v0.1.0 · 3e6933a8eb6a+dirty');
  assert.equal(formatIdentity(UNKNOWN_IDENTITY), 'unknown');
});
