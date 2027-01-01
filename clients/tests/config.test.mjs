import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientConfig, workflowConfig } from '../config.mjs';

const preview = { CLIENT_ORIGIN: 'https://chat.example.invalid', CLIENT_VERSION: '1.2.3' };
const release = { ...preview, CLIENT_ORIGIN: 'https://chat.example.org', CLIENT_RELEASE: 'true' };

test('one HTTPS origin and one version feed all three clients', () => {
  assert.deepEqual(clientConfig(preview), {
    origin: preview.CLIENT_ORIGIN, version: '1.2.3', code: 1_002_003, release: false,
  });
  assert.equal(clientConfig({ CLIENT_ORIGIN: 'https://localhost:8443' }).origin, 'https://localhost:8443');
  assert.equal(clientConfig(release).release, true);
});

test('a build cannot interpolate credentials, URL paths, sources of code or untrusted schemes', () => {
  for (const origin of [
    undefined, '', 'file:///tmp/site', 'javascript:example()', 'http://chat.example.org',
    'https://user:pass@chat.example.org', 'https://chat.example.org/', 'https://chat.example.org:443',
    'https://chat.example.org:0', 'https://chat.example.org/a', 'https://chat.example.org?q=1',
    'https://chat.example.org#other', 'https://chat.example.org\n', 'https://chat.example.org\\evil',
    'https://bad-.example.org', 'https://chat..example.org', 'https://bad_name.example.org',
    'https://$HOME', 'https://chat.example.org";alert(1)', 'https://CHAT.example.org',
  ]) assert.throws(() => clientConfig({ ...preview, CLIENT_ORIGIN: origin }), /CLIENT_ORIGIN/);
});

test('production Android association requires a deployment DNS name on the standard port', () => {
  for (const origin of [preview.CLIENT_ORIGIN, 'https://localhost', 'https://127.0.0.1',
    'https://example.test', 'https://chat.example.org:8443', 'https://chat.localhost']) {
    assert.throws(() => clientConfig({ ...release, CLIENT_ORIGIN: origin }), /deployment domain/);
  }
  assert.throws(() => clientConfig({ ...release, CLIENT_RELEASE: 'yes' }));
});

test('version codes are ordered, fit Android and have no ambiguous components', () => {
  const code = version => clientConfig({ ...preview, CLIENT_VERSION: version }).code;
  for (const v of ['0.0.0', '1.2', '01.2.3', '1.0.0-beta', '1.1000.0', '1.0.1000', '2100.0.1',
    '1.2.3\nother=value', '..', '1.2.3/../file']) assert.throws(() => code(v));
  assert.equal(code('0.0.1'), 1);
  assert.equal(code('2100.0.0'), 2_100_000_000);
  assert.ok(code('1.999.999') < code('2.0.0'));
});

test('workflow signing requires a version tag and uses its version even when package.json differs', () => {
  const tag = { ...release, GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v3.4.5' };
  assert.equal(workflowConfig(tag).version, '3.4.5');
  assert.throws(() => workflowConfig({ ...tag, GITHUB_REF_TYPE: 'branch' }));
  for (const ref of ['v3.4.5-rc.1', '3.4.5', 'v3.4.5\nbad=1', 'v3.4.5; command']) {
    assert.throws(() => workflowConfig({ ...tag, GITHUB_REF_NAME: ref }));
  }
  assert.equal(workflowConfig({ ...preview, GITHUB_REF_TYPE: 'branch' }).release, false);
});
