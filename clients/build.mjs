import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clientConfig, workflowConfig } from './config.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist');
const icons = join(here, '../web/public');
const target = process.argv[2];
const { origin, version, code, release } = target === 'workflow' ? workflowConfig(process.env) : clientConfig();
const name = `EzChatPulse-${version}`;

function run(file, args, cwd) {
  const child = spawnSync(file, args, { stdio: 'inherit', cwd });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${file} failed (${child.status ?? child.signal})`);
}

function write(file, content, mode = 0o644) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  chmodSync(file, mode);
}

function linux() {
  // Stage on a native filesystem even for checkouts on NTFS or a network share.
  const stage = mkdtempSync(join(tmpdir(), 'ezchatpulse-'));
  const mask = process.umask(0o022);
  try { packageLinux(join(stage, 'linux')); }
  finally {
    process.umask(mask);
    rmSync(stage, { recursive: true, force: true });
  }
}

function packageLinux(pkg) {
  const usr = join(pkg, 'usr');
  const app = join(usr, 'lib/ezchatpulse');
  write(join(app, 'app.py'), readFileSync(join(here, 'linux/app.py'), 'utf8').replace('@@ORIGIN@@', origin));
  write(join(app, 'icon.png'), readFileSync(join(icons, 'icon-192.png')));
  write(join(usr, 'share/icons/hicolor/512x512/apps/ezchatpulse.png'), readFileSync(join(icons, 'icon-512.png')));
  write(join(usr, 'share/applications/org.ezchatpulse.Client.desktop'),
    readFileSync(join(here, 'linux/org.ezchatpulse.Client.desktop')));
  write(join(usr, 'bin/ezchatpulse'), `#!/bin/sh
exec /usr/bin/python3 -I "$(dirname "$(readlink -f "$0")")/../lib/ezchatpulse/app.py" "$@"
`, 0o755);
  write(join(usr, 'share/doc/ezchatpulse/copyright'), readFileSync(join(here, '../LICENSE')));
  write(join(pkg, 'DEBIAN/control'), `Package: ezchatpulse
Version: ${version}
Section: net
Priority: optional
Architecture: all
Maintainer: EzChatPulse contributors <maintainers@example.invalid>
Depends: python3 (>= 3.10), python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1, gir1.2-ayatanaappindicator3-0.1, gir1.2-notify-0.7
Description: EzChatPulse desktop client
 Single-instance GTK desktop client for ${origin}.
`);
  run('dpkg-deb', ['--root-owner-group', '--build', pkg, join(out, `${name}-linux-all.deb`)], here);
  run('tar', ['--sort=name', '--owner=0', '--group=0', '--numeric-owner',
    '-czf', join(out, `${name}-linux.tar.gz`), 'usr'], pkg);
}

function windows() {
  const dir = join(here, 'windows');
  const pkg = join(out, 'windows');
  rmSync(pkg, { recursive: true, force: true });
  // ICO files can embed a PNG directly. Reuse the web artwork without adding an image converter.
  const image = readFileSync(join(icons, 'icon-192.png'));
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header[6] = header[7] = 192;
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(image.length, 14);
  header.writeUInt32LE(header.length, 18);
  write(join(dir, 'obj/app.ico'), Buffer.concat([header, image]));
  write(join(dir, 'obj/Client.g.cs'), `internal static class Client { public const string Origin = "${origin}"; }\n`);
  // The packages lock file pins the exact versions; locked mode itself is off
  // because the .NET 10 SDK on Windows infers a runtime identifier, which makes
  // the RID-less lock file from this repository fail NU1004.
  run('dotnet', ['build', 'EzChatPulse.csproj', '-c', 'Release', '-p:Version=' + version,
    '-p:RestorePackagesWithLockFile=true', '-o', pkg], dir);
  const zip = join(out, `${name}-windows-x64.zip`);
  const files = ['EzChatPulse.exe', 'EzChatPulse.exe.config', 'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll', 'runtimes', 'WebView2', 'LICENSE.txt'];
  copyFileSync(join(here, '../LICENSE'), join(pkg, 'LICENSE.txt'));
  rmSync(zip, { force: true });
  if (process.platform === 'win32') {
    run('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
      `Compress-Archive -LiteralPath ${files.map(f => `'${f}'`).join(',')} -DestinationPath '../${name}-windows-x64.zip'`], pkg);
  } else run('zip', ['-qr', zip, ...files], pkg);
}

function android() {
  const dir = join(here, 'android');
  const res = join(dir, 'build/generated/client/res/drawable-nodpi');
  write(join(res, 'app_icon.png'), readFileSync(join(icons, 'icon-192.png')));
  write(join(res, 'app_maskable.png'), readFileSync(join(icons, 'icon-maskable-512.png')));
  write(join(res, 'notification.png'), readFileSync(join(icons, 'notify-badge.png')));
  write(join(dir, 'build/generated/client/assets/LICENSE.txt'), readFileSync(join(here, '../LICENSE')));
  const variant = release ? 'release' : 'debug';
  run('gradle', ['--no-daemon', '--console=plain', `-PclientOrigin=${origin}`, `-PclientVersion=${version}`,
    `-PclientCode=${code}`, release ? 'assembleRelease' : 'assembleDebug', 'lint' + (release ? 'Release' : 'Debug')], dir);
  const suffix = release ? 'release-unsigned' : 'debug';
  copyFileSync(join(dir, `build/outputs/apk/${variant}/android-${suffix}.apk`), join(out, `${name}-android-${suffix}.apk`));
}

mkdirSync(out, { recursive: true });
switch (target) {
  case 'linux': linux(); break;
  case 'windows': windows(); break;
  case 'android': android(); break;
  case 'workflow':
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
    break;
  case 'check': console.log(`Validated client version ${version} (Android ${code})`); break;
  default: throw new Error('Usage: npm run clients:build -- linux|windows|android|check');
}
