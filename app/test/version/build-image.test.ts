import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, '..', '..', 'deploy', 'build-image.sh');
const tmp = mkdtempSync(join(tmpdir(), 'bi-test-'));
const home = join(tmp, 'home'); mkdirSync(home);
const genv: Record<string, string> = { ...process.env as Record<string, string>, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
for (const k of Object.keys(genv)) if (k.startsWith('GIT_') && !['GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL'].includes(k)) delete genv[k];
const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false', ...a], { cwd, env: genv, encoding: 'utf8', stdio: 'pipe' }).trim();
test.after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
function mkRepo() {
  const repo = join(tmp, 'r' + n++);
  mkdirSync(join(repo, 'app/deploy'), { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'app/Dockerfile'), 'FROM scratch\n');
  writeFileSync(join(repo, 'app/marker.txt'), 'v1\n');
  copyFileSync(SCRIPT, join(repo, 'app/deploy/build-image.sh'));
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'one');
  return repo;
}
function mkFake(exit = 0) {
  const d = mkdtempSync(join(tmp, 'fake-'));
  const out = join(d, 'out'); mkdirSync(out);
  const args = join(d, 'args.txt');
  const bin = join(d, 'docker');
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}'\ntar -xf - -C '${out}'\n[ ${exit} -eq 0 ] || exit ${exit}\necho sha256:fake\n`);
  chmodSync(bin, 0o755);
  return { bin, out, args };
}
function run(repo: string, fake: { bin: string }, ref: string, cwd = repo) {
  return spawnSync('bash', [join(repo, 'app/deploy/build-image.sh'), ref], { cwd, env: { ...genv, DOCKER: fake.bin }, encoding: 'utf8' });
}

test('annotated release tag', () => {
  const repo = mkRepo(); git(repo, 'tag', '-a', 'v0.1.0', '-m', 'r');
  const sha = git(repo, 'rev-parse', 'HEAD'); const f = mkFake();
  const r = run(repo, f, 'v0.1.0');
  assert.equal(r.status, 0, r.stderr);
  const args = readFileSync(f.args, 'utf8');
  assert.ok(args.includes('APP_COMMIT=' + sha)); assert.ok(args.includes('APP_TAG=v0.1.0'));
  assert.match(r.stdout, /Built auction-app:latest/);
  assert.ok(r.stdout.includes('commit: ' + sha)); assert.ok(r.stdout.includes('tag: v0.1.0')); assert.ok(r.stdout.includes('image: sha256:fake'));
});

test('older ref with dirty app/ and newer HEAD', () => {
  const repo = mkRepo(); const old = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'app/marker.txt'), 'v2\n'); git(repo, 'commit', '-qam', 'two');
  writeFileSync(join(repo, 'app/marker.txt'), 'staged\n'); git(repo, 'add', 'app/marker.txt');
  writeFileSync(join(repo, 'app/marker.txt'), 'unstaged\n');
  writeFileSync(join(repo, 'app/new.txt'), 'untracked');
  const f = mkFake();
  const r = run(repo, f, old);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(f.out, 'marker.txt'), 'utf8'), 'v1\n');
  assert.ok(!existsSync(join(f.out, 'new.txt')));
  const args = readFileSync(f.args, 'utf8');
  assert.ok(args.includes('APP_COMMIT=' + old));
  assert.ok(args.split('\n').includes('APP_TAG='));
  assert.ok(r.stdout.includes('tag: none')); assert.match(r.stderr, /create or fetch its annotated tag/);
});

test('invalid ref fails without invoking docker', () => {
  const repo = mkRepo(); const f = mkFake();
  const r = run(repo, f, 'no-such-ref');
  assert.notEqual(r.status, 0); assert.ok(!existsSync(f.args));
});

test('lightweight release tag fails', () => {
  const repo = mkRepo(); git(repo, 'tag', 'v1.0.0'); const f = mkFake();
  const r = run(repo, f, 'HEAD');
  assert.notEqual(r.status, 0); assert.ok(!existsSync(f.args)); assert.ok(!r.stdout.includes('Built'));
});

test('two release tags fail', () => {
  const repo = mkRepo(); git(repo, 'tag', '-a', 'v1.0.0', '-m', 'a'); git(repo, 'tag', '-a', 'v1.0.1', '-m', 'b'); const f = mkFake();
  const r = run(repo, f, 'HEAD');
  assert.notEqual(r.status, 0); assert.ok(!existsSync(f.args));
});

test('docker failure fails with no Built line', () => {
  const repo = mkRepo(); const f = mkFake(1);
  const r = run(repo, f, 'HEAD');
  assert.notEqual(r.status, 0); assert.ok(!r.stdout.includes('Built'));
});

test('works from an unrelated cwd', () => {
  const repo = mkRepo(); const f = mkFake();
  const r = run(repo, f, 'HEAD', tmp);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('commit: ' + git(repo, 'rev-parse', 'HEAD')));
});

test('--image overrides the image name; default stays auction-app:latest', () => {
  const repo = mkRepo(); const f = mkFake();
  const d = run(repo, f, 'HEAD');
  assert.equal(d.status, 0, d.stderr);
  assert.ok(readFileSync(f.args, 'utf8').split('\n').includes('auction-app:latest'));
  const r = spawnSync('bash', [join(repo, 'app/deploy/build-image.sh'), '--local', '--image', 'auction-app-vtest:a', 'HEAD'], { cwd: repo, env: { ...genv, DOCKER: f.bin }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(f.args, 'utf8').split('\n').includes('auction-app-vtest:a'));
  assert.ok(r.stdout.includes('Built auction-app-vtest:a'));
});

test('--image rejects unsafe names without invoking docker', () => {
  const repo = mkRepo(); const f = mkFake();
  const r = spawnSync('bash', [join(repo, 'app/deploy/build-image.sh'), '--local', '--image', "x'; rm -rf /", 'HEAD'], { cwd: repo, env: { ...genv, DOCKER: f.bin }, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  assert.ok(!existsSync(f.args));
});
