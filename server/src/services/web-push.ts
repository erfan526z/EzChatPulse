import {
  createCipheriv, createECDH, createPrivateKey, ECDH, hkdfSync, randomBytes, sign, type KeyObject,
} from 'node:crypto';
import { BadRequest } from '../errors.js';

export interface Vapid {
  publicKey: string;
  privateKey: KeyObject;
  subject: string;
}

function decode(value: unknown, length: number): Buffer {
  if (typeof value !== 'string' || value.length > 100) throw new BadRequest('Invalid push key');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== length || bytes.toString('base64url') !== value) throw new BadRequest('Invalid push key');
  return bytes;
}

/** Derive the public key from the private one so the two cannot drift apart. */
export function readVapid(secret?: string, subject?: string): Vapid | null {
  if (!secret && !subject) return null;
  try {
    if (!subject || !/^(?:mailto:[^\s@]+@[^\s@]+|https:\/\/[^\s]+)$/.test(subject)) throw new Error();
    const contact = new URL(subject);
    if (contact.username || contact.password) throw new Error();
    const key = createECDH('prime256v1');
    key.setPrivateKey(decode(secret, 32));
    const point = key.getPublicKey();
    const privateKey = createPrivateKey({
      format: 'jwk',
      key: {
        kty: 'EC', crv: 'P-256', d: secret,
        x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'),
      },
    });
    return { subject, privateKey, publicKey: point.toString('base64url') };
  } catch {
    console.warn('Web Push disabled: check VAPID_PRIVATE_KEY and VAPID_SUBJECT');
    return null;
  }
}

export interface PushDevice {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** An authenticated user must not be able to make the server POST to an arbitrary URL. */
function provider(endpoint: string): URL {
  try {
    const url = new URL(endpoint);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
        url.href === endpoint && endpoint.length <= 2048 && url.pathname.length > 1 &&
        (url.hostname === 'fcm.googleapis.com' || url.hostname === 'updates.push.services.mozilla.com' ||
         url.hostname === 'push.services.mozilla.com' || url.hostname === 'web.push.apple.com' ||
         url.hostname.endsWith('.notify.windows.com'))) return url;
  } catch { /* same generic error for all invalid URLs */ }
  throw new BadRequest('Unsupported push provider');
}

export function parseDevice(input: unknown): PushDevice {
  const sub = input as { endpoint?: string; keys?: { auth?: string; p256dh?: string } } | undefined;
  if (typeof sub?.endpoint !== 'string' || !sub.keys?.auth || !sub.keys.p256dh) {
    throw new BadRequest('Invalid push subscription');
  }
  provider(sub.endpoint);
  decode(sub.keys.auth, 16);
  const point = decode(sub.keys.p256dh, 65);
  try {
    if (point[0] !== 4) throw new Error();
    ECDH.convertKey(point, 'prime256v1'); // validates the uncompressed P-256 point
  } catch {
    throw new BadRequest('Invalid push key');
  }
  return { endpoint: sub.endpoint, auth: sub.keys.auth, p256dh: sub.keys.p256dh };
}

// RFC 8291 §3 / RFC 8188: a single final aes128gcm record. The per-delivery
// ECDH key is independent of the installation's long-lived VAPID signing key.
export function encryptPush(device: PushDevice, plaintext: Buffer, ephemeral?: ECDH, salt = randomBytes(16)): Buffer {
  if (plaintext.length > 3993) throw new Error('Push body too large');
  const key = ephemeral ?? createECDH('prime256v1');
  const publicKey = ephemeral ? key.getPublicKey() : key.generateKeys();
  const receiver = decode(device.p256dh, 65);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), receiver, publicKey]);
  const ikm = hkdfSync('sha256', key.computeSecret(receiver), decode(device.auth, 16), info, 32);
  const derive = (name: string, length: number) =>
    Buffer.from(hkdfSync('sha256', ikm, salt, `Content-Encoding: ${name}\0`, length));
  const cipher = createCipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12));
  const header = Buffer.alloc(5);
  header.writeUInt32BE(4096);
  header[4] = publicKey.length;
  return Buffer.concat([salt, header, publicKey, cipher.update(plaintext), cipher.update(Buffer.of(2)),
    cipher.final(), cipher.getAuthTag()]);
}

export interface PushNotice {
  chatId: number;
  count: number;
}

export type PushTransport = (device: PushDevice, notice: PushNotice, vapid: Vapid) => Promise<number>;

/** RFC 8292. Endpoints, credentials and provider response bodies must stay out of logs. */
export const sendWebPush: PushTransport = async (device, notice, vapid) => {
  const target = provider(device.endpoint);
  const encode = (obj: object) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const claims = { aud: target.origin, exp: Math.floor(Date.now() / 1000) + 3600, sub: vapid.subject };
  const input = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const signature = sign('sha256', Buffer.from(input), { key: vapid.privateKey, dsaEncoding: 'ieee-p1363' });
  const body = encryptPush(device, Buffer.from(JSON.stringify({ ...notice, device: device.p256dh })));
  const result = await fetch(target, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: {
      authorization: `vapid t=${input}.${signature.toString('base64url')}, k=${vapid.publicKey}`,
      'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: '300',
    },
    body: new Uint8Array(body),
  });
  await result.body?.cancel();
  return result.status;
};
