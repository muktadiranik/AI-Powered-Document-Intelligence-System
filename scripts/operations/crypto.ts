import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable, Writable } from 'node:stream';
export function backupKey() {
  const filename = process.env['BACKUP_ENCRYPTION_KEY_FILE'];
  if (filename && process.env['BACKUP_ENCRYPTION_KEY'])
    throw Error('Configure backup key or its file, not both');
  const text = filename
    ? readFileSync(filename, 'utf8').trim()
    : (process.env['BACKUP_ENCRYPTION_KEY'] ?? '');
  if (!/^[a-f0-9]{64}$/i.test(text))
    throw Error('BACKUP_ENCRYPTION_KEY must be a random 32-byte hex key supplied separately');
  return Buffer.from(text, 'hex');
}
const derive = (key: Buffer, purpose: string) =>
  Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), purpose, 32));
export async function encryptTo(input: Readable, path: string, key: Buffer) {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', derive(key, 'docintel-backup-data-v1'), iv);
  await pipeline(input, cipher, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
  return {
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    sha256: await fileHash(path),
  };
}
export async function decryptTo(
  path: string,
  output: Writable,
  key: Buffer,
  info: { iv: string; tag: string; sha256: string },
) {
  if ((await fileHash(path)) !== info.sha256) throw Error('BACKUP_CHECKSUM_MISMATCH');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    derive(key, 'docintel-backup-data-v1'),
    Buffer.from(info.iv, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(info.tag, 'hex'));
  await pipeline(createReadStream(path), decipher, output);
}
export async function fileHash(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
export function signManifest(value: unknown, key: Buffer) {
  return createHmac('sha256', derive(key, 'docintel-backup-manifest-v1'))
    .update(JSON.stringify(value))
    .digest('hex');
}
export function verifyManifest(value: unknown, signature: string, key: Buffer) {
  const expected = Buffer.from(signManifest(value, key), 'hex'),
    actual = Buffer.from(signature, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw Error('BACKUP_MANIFEST_AUTHENTICATION_FAILED');
}
