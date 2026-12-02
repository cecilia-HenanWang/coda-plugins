import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { bootstrap, deprecate, main, packages, publish, published, selectPackages } from '../scripts/publish-npm.mjs';

test('only a missing npm version is eligible for publication; registry failures stop it', () => {
  assert.equal(published('@coda-console/claude@1.0.0', () => ({ status: 0, stdout: '"1.0.0"' })), true);
  assert.equal(published('@coda-console/claude@1.0.0', () => ({ status: 1, stdout: '{"error":{"code":"E404"}}' })), false);
  for (const code of ['E401', 'E403', 'E429', 'E500']) {
    assert.throws(() => published('@coda-console/claude@1.0.0', () => ({ status: 1, stdout: JSON.stringify({ error: { code } }), stderr: code })), /读取 .* 失败/);
  }
  assert.throws(() => published('@coda-console/claude@1.0.0', () => ({ status: null, error: new Error('npm not found') })), /npm not found/);
});

test('every package here has a public @coda-console name, or publish.yml stops at it', () => {
  const list = packages();
  assert.ok(list.length > 1);
  assert.ok(list.every(({ dir }) => dir.includes('/plugins/')), 'the private test root is never published');
  assert.ok(!list.some(({ manifest }) => manifest.name === 'coda-plugins'));
});

test('npm saying the version already exists counts as published; any other publish failure stops the release', t => {
  t.mock.method(process.stdout, 'write', () => true);
  t.mock.method(process.stderr, 'write', () => true);
  const spec = '@coda-console/claude@1.0.0', fail = stderr => () => ({ status: 1, stdout: '', stderr });
  let called;
  assert.equal(publish(spec, '/pkg', (...args) => { called = args; return { status: 0, stdout: '+ ok', stderr: '' }; }), false);
  assert.deepEqual(called, ['npm', ['publish', '--access=public', '--ignore-scripts', ...REG], { cwd: '/pkg', encoding: 'utf8' }]);
  assert.equal(publish(spec, '/pkg', fail('npm error code E409\nnpm error 409 Conflict - PUT https://registry.npmjs.org/@coda-console%2fclaude - Cannot publish over previously staged version "0.8.7".')), true);
  assert.equal(publish(spec, '/pkg', fail('npm error code E403\nnpm error You cannot publish over the previously published versions: 1.0.0.')), true);
  for (const stderr of ['npm error code ENEEDAUTH', 'npm error code E500', 'npm error code E403\nnpm error 403 Forbidden - You do not have permission', 'npm error code E409\nnpm error 409 Conflict - something else'])
    assert.throws(() => publish(spec, '/pkg', fail(stderr)), /发布 .* 失败/);
  assert.throws(() => publish(spec, '/pkg', () => ({ status: null, error: new Error('npm not found') })), /npm not found/);
});

// The scope flag keeps an npmrc `@coda-console:registry` from redirecting what we write; credentials stay in the npmrc.
const REG = ['--registry=https://registry.npmjs.org', '--@coda-console:registry=https://registry.npmjs.org'];
const NAME = '@coda-console/foo';
const pkg = { dir: '/plugins/foo', manifest: { name: NAME, version: '1.2.3', repository: { type: 'git', url: 'git+https://github.com/coda-console/coda-plugins.git' } } };
const E404 = { status: 1, stdout: '{"error":{"code":"E404"}}' };
const trustJson = (over = {}) => JSON.stringify({ id: 'abc', type: 'github', file: 'publish.yml', repository: 'coda-console/coda-plugins', permissions: ['createPackage'], ...over }, null, 2);

// A fake npm that records calls and answers by subcommand.
function fakeNpm(answers) {
  const calls = [];
  const run = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const key = args[0] === 'trust' ? `trust ${args[1]}` : args[0];
    const answer = answers[key];
    return typeof answer === 'function' ? answer(args, options) : answer ?? { status: 0, stdout: '' };
  };
  return { run, calls, verbs: () => calls.map(({ args }) => args[0] === 'trust' ? `trust ${args[1]}` : args[0]) };
}

test('--package selects exactly one listed package; unknown, empty or lookalike names touch nothing', () => {
  const all = [pkg, { dir: '/plugins/bar', manifest: { name: '@coda-console/bar' } }];
  assert.equal(selectPackages(all, undefined), all);
  assert.deepEqual(selectPackages(all, NAME), [pkg]);
  for (const name of ['', '@coda-console/baz', 'foo', '@coda-console/fo', '@coda-console/*'])
    assert.throws(() => selectPackages(all, name), /--package .* 不在本仓公开包清单/);
});

test('--package cannot be given a package outside plugins/, and stops before any npm call', async () => {
  const { run, calls } = fakeNpm({});
  await assert.rejects(main(['--package', '@coda-console/relay'], { run, list: () => [pkg] }), /不在本仓公开包清单/);
  await assert.rejects(main(['--bootstrap', '--package', '@coda-console/relay'], { run, list: () => [pkg] }), /不在本仓公开包清单/);
  assert.equal(calls.length, 0);
});

test('bootstrap: a registry E404 publishes the 0.0.0 placeholder, then creates trust when none exists', () => {
  let staged;
  const npm = fakeNpm({
    view: E404,
    publish: (args, { cwd }) => { staged = { cwd, manifest: JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')) }; return { status: 0 }; },
    'trust list': { status: 0, stdout: '' },
  });
  bootstrap(pkg, npm.run);
  assert.deepEqual(npm.verbs(), ['view', 'publish', 'trust list', 'trust github']);
  assert.deepEqual(npm.calls[1].args, ['publish', '--access=public', '--tag=bootstrap', '--ignore-scripts', ...REG]);
  assert.equal(staged.manifest.version, '0.0.0');
  assert.equal(staged.manifest.name, NAME);
  assert.equal(existsSync(staged.cwd), false, 'the staging directory is removed');
  assert.deepEqual(npm.calls[2].args, ['trust', 'list', NAME, '--json', ...REG]);
  assert.deepEqual(npm.calls[3].args, ['trust', 'github', NAME, '--repo', 'coda-console/coda-plugins', '--file', 'publish.yml', '--allow-publish', '--yes', ...REG]);
  assert.equal(npm.calls[3].options.cwd, '/plugins/foo');
});

test('bootstrap: no spawn option replaces the environment, so the caller\'s npm_config_* isolation reaches npm', () => {
  const npm = fakeNpm({ view: { status: 0, stdout: '"1.0.0"' }, 'trust list': { status: 0, stdout: '' } });
  bootstrap(pkg, npm.run);
  assert.ok(npm.calls.every(({ options }) => !('env' in options)));
});

test('bootstrap: an existing package with matching trust is reused without creating anything', t => {
  const log = t.mock.method(console, 'log', () => {});
  for (const stdout of [trustJson(), `[${trustJson()}]`, `${trustJson()}\n${trustJson({ id: 'def' })}`, JSON.stringify({ type: 'github', claims: { repository: 'coda-console/coda-plugins', workflow_ref: { file: 'publish.yml' } }, permissions: ['createPackage'] }),
    JSON.stringify({ type: 'github', file: 'publish.yml', repository: 'coda-console/coda-plugins', allowPublish: true })]) {
    const npm = fakeNpm({ view: { status: 0, stdout: '"0.0.0"' }, 'trust list': { status: 0, stdout } });
    bootstrap(pkg, npm.run);
    assert.deepEqual(npm.verbs(), ['view', 'trust list']);
  }
  assert.match(log.mock.calls.at(-1).arguments[0], /复用/);
});

test('bootstrap: conflicting trust fails with expected-versus-actual differences and creates nothing', () => {
  const cases = [
    [{ repository: 'someone/else' }, /repository：预期 coda-console\/coda-plugins，实际 someone\/else/],
    [{ file: 'release.yml' }, /workflow file：预期 publish\.yml，实际 release\.yml/],
    [{ permissions: ['createStagedPackage'] }, /permissions：预期含 createPackage，实际 createStagedPackage/],
    [{ permissions: undefined }, /permissions：预期含 createPackage，实际 无/],
    [{ type: 'gitlab' }, /provider：预期 github，实际 gitlab/],
    [{ environment: 'prod' }, /environment：预期 无，实际 prod/],
  ];
  for (const [over, message] of cases) {
    const npm = fakeNpm({ view: { status: 0, stdout: '"0.0.0"' }, 'trust list': { status: 0, stdout: trustJson(over) } });
    assert.throws(() => bootstrap(pkg, npm.run), message);
    assert.deepEqual(npm.verbs(), ['view', 'trust list']);
  }
  const mixed = fakeNpm({ view: { status: 0, stdout: '"0.0.0"' }, 'trust list': { status: 0, stdout: `${trustJson()}\n${trustJson({ repository: 'x/y' })}` } });
  assert.throws(() => bootstrap(pkg, mixed.run), /预期 coda-console\/coda-plugins，实际 x\/y/);
});

test('bootstrap: unparseable or failed trust listing is an error, never a silent continue', () => {
  for (const stdout of ['Not JSON', '{"type":"github"', '"a string"', '[1]', `${trustJson()} trailing`, 'null']) {
    const npm = fakeNpm({ view: { status: 0, stdout: '"0.0.0"' }, 'trust list': { status: 0, stdout } });
    assert.throws(() => bootstrap(pkg, npm.run), /无法解析 npm trust list 输出/, stdout);
    assert.deepEqual(npm.verbs(), ['view', 'trust list']);
  }
  const failed = fakeNpm({ view: { status: 0, stdout: '"0.0.0"' }, 'trust list': { status: 1, stdout: '', stderr: 'E401' } });
  assert.throws(() => bootstrap(pkg, failed.run), /读取 .* 可信发布配置失败/);
});

test('bootstrap: only E404 allows the placeholder; any other lookup error stops before publishing', () => {
  for (const code of ['E401', 'E403', 'E429', 'E500']) {
    const npm = fakeNpm({ view: { status: 1, stdout: JSON.stringify({ error: { code } }), stderr: code } });
    assert.throws(() => bootstrap(pkg, npm.run), /读取 .* 失败/);
    assert.deepEqual(npm.verbs(), ['view']);
  }
  const placeholder = fakeNpm({ view: E404, publish: { status: 1 } });
  assert.throws(() => bootstrap(pkg, placeholder.run), /发布 .* 占位 失败/);
  assert.deepEqual(placeholder.verbs(), ['view', 'publish']);
  const trust = fakeNpm({ view: { status: 0, stdout: '"0.0.0"' }, 'trust list': { status: 0, stdout: '' }, 'trust github': { status: 1 } });
  assert.throws(() => bootstrap(pkg, trust.run), /配置 .* 可信发布 失败/);
});

// A fake registry fetch: each call answers the next response ({ status, body }), the last one repeating.
function fakeFetch(...responses) {
  const urls = [];
  const fetch = async url => {
    urls.push(url);
    const { status = 200, body } = responses.length > 1 ? responses.shift() : responses[0];
    return { status, json: async () => body };
  };
  return { fetch, urls };
}
const version = (v, deprecated) => ({ body: { name: NAME, version: v, ...(deprecated && { deprecated }) } });

test('deprecate: only an exact SemVer version, a non-empty message and an @coda-console name are accepted', async () => {
  const valid = { name: NAME, version: '0.4.0', message: 'retired' };
  const reject = (over, message) => assert.rejects(deprecate({ ...valid, ...over }, () => assert.fail('npm must not run'), undefined, () => assert.fail('registry must not be read')), message);
  for (const v of [undefined, '', '*', '^0.4.0', '~0.4.0', '>=0.4.0', '0.4.0 || 0.5.0', '0.4.0 - 0.5.0', '0.4.x', 'latest', 'v0.4.0', '=0.4.0', '0.4', '01.2.3',
    '0.4.0+build', '0.4.0-rc.1+build.5', '0.4.0+', '0.4.0-01', '0.4.0-rc.01', '0.4.0-', '0.4.0-rc..1', '0.4.0-rc_1'])
    await reject({ version: v }, /精确的单个 semver/);
  for (const message of [undefined, '', '   \n'])
    await reject({ message }, /非空的 --message/);
  for (const name of [undefined, '', 'foo', '@other/foo', '@coda-console/Foo', '@coda-console/', '@coda-console/a/b'])
    await reject({ name }, /@coda-console\/\*/);
  await assert.rejects(main(['--deprecate', '--version', '0.4.0', '--message', 'm'], { run: () => assert.fail() }), /@coda-console/);
  await assert.rejects(main(['--deprecate', '--bootstrap', '--package', NAME, '--version', '0.4.0', '--message', 'm']), /不能与/);
  await assert.rejects(main(['--version', '0.4.0']), /只用于 --deprecate/);
});

test('deprecate: accepts exact and prerelease versions, and a message that starts with a hyphen goes after --', async t => {
  t.mock.method(console, 'log', () => {});
  for (const v of ['0.4.0', '0.0.0-stage', '1.0.0-rc.1', '1.0.0-0', '1.0.0-0a.x-y']) {
    const npm = fakeNpm({}), registry = fakeFetch(version(v, '--use 1.0 instead'));
    await deprecate({ name: NAME, version: v, message: '  --use 1.0 instead ' }, npm.run, undefined, registry.fetch);
    assert.deepEqual(npm.calls.map(({ args }) => args), [['deprecate', ...REG, '--', `${NAME}@${v}`, '--use 1.0 instead']]);
  }
});

test('deprecate: for a package already removed from plugins/, reads the raw registry document before and after writing', async t => {
  t.mock.method(console, 'log', () => {});
  const npm = fakeNpm({}), registry = fakeFetch(version('0.0.0-stage'), version('0.0.0-stage', 'use 1.0 instead'));
  const calls = [];
  await main(['--deprecate', '--package', '@coda-console/relay', '--version', '0.0.0-stage', '--message', '  use 1.0 instead  '], {
    run: (...args) => { calls.push(registry.urls.length); return npm.run(...args); },
    fetch: registry.fetch, list: () => assert.fail('plugins/ is not consulted'), sleep: () => assert.fail('no wait needed') });
  assert.deepEqual(npm.calls.map(({ args }) => args), [['deprecate', ...REG, '--', '@coda-console/relay@0.0.0-stage', 'use 1.0 instead']]);
  assert.deepEqual(registry.urls, Array(2).fill('https://registry.npmjs.org/@coda-console%2Frelay/0.0.0-stage'));
  assert.deepEqual(calls, [1], 'the version is looked up exactly once before npm deprecate runs');
});

test('deprecate: a version that does not exist on npm is never written', async () => {
  for (const response of [{ status: 404, body: { error: 'Not found' } }, { body: { name: NAME, version: '0.4.1' } }, { body: {} }]) {
    const npm = fakeNpm({});
    await assert.rejects(deprecate({ name: NAME, version: '0.4.0', message: 'retired' }, npm.run, undefined, fakeFetch(response).fetch), /在 npm 上不存在/);
    assert.equal(npm.calls.length, 0);
  }
});

test('deprecate: tolerates registry propagation delay with bounded retries, then fails on mismatch', async t => {
  t.mock.method(console, 'log', () => {});
  const waits = [];
  const sleep = async ms => { waits.push(ms); };
  const input = { name: NAME, version: '0.4.0', message: 'retired' };
  const lagging = fakeFetch(version('0.4.0'), version('0.4.0'), version('0.4.0', 'older text'), { status: 502, body: {} }, version('0.4.0', 'retired'));
  await deprecate(input, fakeNpm({}).run, sleep, lagging.fetch);
  assert.equal(lagging.urls.length, 5);
  assert.equal(waits.length, 3);

  waits.length = 0;
  const stuck = fakeFetch(version('0.4.0'), version('0.4.0', 'other'));
  await assert.rejects(deprecate(input, fakeNpm({}).run, sleep, stuck.fetch), /废弃核验失败：预期 "retired"，实际 "other"/);
  assert.equal(stuck.urls.length, 6);
  assert.equal(waits.length, 4);

  const unreadable = fakeFetch(version('0.4.0'), { status: 404, body: {} });
  await assert.rejects(deprecate(input, fakeNpm({}).run, sleep, unreadable.fetch), /预期 "retired"，读取失败：404/);

  // A message identical to a read-error text must not pass for a deprecation that was never read back.
  const lookalike = fakeFetch(version('0.4.0'), { status: 404, body: {} });
  await assert.rejects(deprecate({ ...input, message: '读取失败：404' }, fakeNpm({}).run, sleep, lookalike.fetch), /废弃核验失败/);

  const rejected = fakeNpm({ deprecate: { status: 1 } });
  await assert.rejects(deprecate(input, rejected.run, sleep, fakeFetch(version('0.4.0')).fetch), /废弃 .* 失败/);
});

test('without new flags, default publishing and --dry-run behave as before for every package', async t => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(process.stdout, 'write', () => true);
  const all = packages(), spec = ({ manifest }) => `${manifest.name}@${manifest.version}`;
  const dry = fakeNpm({});
  await main(['--dry-run'], { run: dry.run });
  assert.deepEqual(dry.calls.map(({ args, options }) => [args, options.cwd]), all.map(({ dir }) => [['pack', '--dry-run', '--ignore-scripts', ...REG], dir]));

  const missing = fakeNpm({ view: E404, publish: { status: 0, stdout: '', stderr: '' } });
  await main([], { run: missing.run });
  assert.deepEqual(missing.calls.filter(({ args }) => args[0] === 'view').map(({ args }) => args[1]), all.map(spec));
  assert.deepEqual(missing.calls.filter(({ args }) => args[0] === 'publish').map(({ options }) => options.cwd), all.map(({ dir }) => dir));

  const present = fakeNpm({ view: { status: 0, stdout: '"x"' } });
  await main([], { run: present.run });
  assert.deepEqual(present.verbs(), all.map(() => 'view'));

  const one = fakeNpm({ view: { status: 0, stdout: '"x"' } });
  await main(['--package', all[0].manifest.name], { run: one.run });
  assert.deepEqual(one.calls.map(({ args }) => args[1]), [spec(all[0])]);
});
