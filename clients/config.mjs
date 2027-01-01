import { readFileSync } from 'node:fs';

const defaultVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;

/** Ship one trusted origin. Never accept a server, shell command or access token
 * from the command line of the installed app, an Android intent or a URL. */
export function clientConfig(env = process.env) {
  const origin = env.CLIENT_ORIGIN;
  if (env.CLIENT_RELEASE != null && !['true', 'false'].includes(env.CLIENT_RELEASE)) {
    throw new Error('CLIENT_RELEASE must be true or false');
  }
  const release = env.CLIENT_RELEASE === 'true';
  let url;
  try { url = new URL(origin); } catch { /* validated below */ }
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!url || url.protocol !== 'https:' || url.origin !== origin || url.hostname.length > 253 ||
      !url.hostname.split('.').every(part => label.test(part)) || url.port === '0') {
    throw new Error('CLIENT_ORIGIN must be a canonical HTTPS origin such as https://chat.example.invalid (no trailing slash)');
  }
  if (release && (!url.hostname.includes('.') || /(?:^|\.)(?:invalid|localhost|test|example|\d+)$/.test(url.hostname) ||
      url.port)) {
    throw new Error('A release requires a deployment domain on HTTPS port 443 for Android App Links');
  }
  const version = env.CLIENT_VERSION ?? defaultVersion;
  if (!/^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(version)) {
    throw new Error('CLIENT_VERSION must be MAJOR.MINOR.PATCH with minor and patch under 1000');
  }
  const [major, minor, patch] = version.split('.').map(Number);
  const code = major * 1_000_000 + minor * 1_000 + patch;
  if (code < 1 || code > 2_100_000_000) throw new Error('Version is outside the Android versionCode range');
  return { origin, version, code, release };
}

/** Only explicitly selected version tags can reach a signing job. */
export function workflowConfig(env) {
  const { GITHUB_REF_TYPE: type, GITHUB_REF_NAME: ref } = env;
  if (env.CLIENT_RELEASE === 'true' && type !== 'tag') throw new Error('Select a vMAJOR.MINOR.PATCH tag to release');
  if (type !== 'tag') return clientConfig(env);
  if (!ref?.startsWith('v')) throw new Error('Expected a vMAJOR.MINOR.PATCH tag');
  return clientConfig({ ...env, CLIENT_VERSION: ref.slice(1) });
}
