// Image storage behind a small interface, so local disk can be swapped for blob storage.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface ImageStorage {
  put(data: Buffer, ext: 'jpg' | 'png' | 'webp'): string; // returns a storage key
  get(key: string): { data: Buffer; type: string } | null;
  putNamed(key: string, data: Buffer): void;
}
const TYPES: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
export const KEY_RE = /^[a-z0-9][a-z0-9/_.-]{0,120}$/i;

export function sniffImage(data: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}

export function diskStorage(root: string): ImageStorage {
  mkdirSync(root, { recursive: true });
  const pathOf = (key: string) => {
    if (!KEY_RE.test(key) || key.includes('..')) return null;
    const p = normalize(join(root, key));
    return p.startsWith(normalize(root)) ? p : null;
  };
  return {
    put(data, ext) {
      const key = 'u/' + randomBytes(12).toString('hex') + '.' + ext;
      this.putNamed(key, data);
      return key;
    },
    putNamed(key, data) {
      const p = pathOf(key);
      if (!p) throw new Error('bad key');
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, data);
    },
    get(key) {
      const p = pathOf(key);
      if (!p || !existsSync(p)) return null;
      const ext = key.split('.').pop()!.toLowerCase();
      return { data: readFileSync(p), type: TYPES[ext] ?? 'application/octet-stream' };
    },
  };
}
