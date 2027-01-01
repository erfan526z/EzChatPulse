// Generate once per installation. Never print the private key to a terminal or CI log.
import { createECDH } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) throw new Error('Usage: node scripts/vapid-key.mjs /path/outside/repository/push.env');
const key = createECDH('prime256v1');
key.generateKeys();
const privateKey = key.getPrivateKey().toString('hex').padStart(64, '0');
writeFileSync(file, `VAPID_PRIVATE_KEY=${Buffer.from(privateKey, 'hex').toString('base64url')}\n`, {
  flag: 'wx', mode: 0o600,
});
console.log('Wrote the private key. Set VAPID_SUBJECT to a mailto: or HTTPS contact before enabling push.');
