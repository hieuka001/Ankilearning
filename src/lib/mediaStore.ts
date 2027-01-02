/**
 * Media-by-hash store (nền móng kiểu Anki, 2027-01-02).
 *
 * Trước đây media base64 nhúng thẳng trong document thẻ Firestore, trần
 * 900KB/thẻ khiến bộ lớn (Destination 106MB) bị nén/bỏ audio-ảnh. Nay:
 * - Mỗi file media lưu MỘT lần theo SHA-256 nội dung, thẻ chỉ giữ tham
 *   chiếu `media://<hash>` (64 ký tự) ở mọi trường (HTML, imageUrl,
 *   frontAudio...). Media trùng giữa các thẻ/bộ chỉ tốn một bản.
 * - Byte sống ở Firestore chunk: `users/{uid}/media/{hash}` (meta) +
 *   `.../chunks/{n}` mỗi chunk ~600KB base64 (< trần 1MiB/doc). Không cần
 *   Firebase Storage/Blaze — vẫn trong free tier.
 * - Client cache blob trong IndexedDB (DB riêng) + bộ nhớ: lần phát sau
 *   tức thì và ngoại tuyến vẫn xem/nghe được media đã từng tải.
 * - Thẻ cũ nhúng data-URL vẫn hiển thị bình thường; nút chuyển đổi trong
 *   Cài đặt di chuyển dần sang hash (xem migrateEmbeddedMedia).
 */
import Dexie, { type Table } from 'dexie';
import {
  collection, doc, getDoc, getDocs, writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase';

export const MEDIA_REF_PREFIX = 'media://';
/** Base64 chars per chunk doc (~450KB raw) — safely under 1MiB with overhead. */
export const MEDIA_CHUNK_CHARS = 600_000;

export function isMediaRef(value: string | undefined | null): value is string {
  return typeof value === 'string' && value.startsWith(MEDIA_REF_PREFIX);
}

export function mediaRefHash(ref: string): string {
  return ref.slice(MEDIA_REF_PREFIX.length);
}

export function toMediaRef(hash: string): string {
  return `${MEDIA_REF_PREFIX}${hash}`;
}

/** All media:// hashes referenced in a string (HTML or plain). */
export function findMediaRefs(text: string | undefined | null): string[] {
  if (!text) return [];
  const matches = text.match(/media:\/\/[a-f0-9]{64}/g) || [];
  return Array.from(new Set(matches.map(mediaRefHash)));
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function bytesToBase64(data: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < data.length; i += step) {
    binary += String.fromCharCode(...data.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Split base64 into chunk strings for Firestore docs. Pure. */
export function splitBase64Chunks(base64: string, chunkChars = MEDIA_CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += chunkChars) {
    chunks.push(base64.slice(i, i + chunkChars));
  }
  return chunks.length > 0 ? chunks : [''];
}

export interface MediaMeta {
  hash: string;
  mimeType: string;
  size: number;
  chunkCount: number;
  createdAt: string;
}

// ---- IndexedDB blob cache (separate DB, no clash with review cache) ----
interface CachedMediaRecord {
  hash: string;
  mimeType: string;
  blob: Blob;
  cachedAt: number;
}

class MediaCacheDB extends Dexie {
  media!: Table<CachedMediaRecord, string>;
  constructor() {
    super('ankilearning-media-cache');
    this.version(1).stores({ media: '&hash,cachedAt' });
  }
}

let mediaCacheDb: MediaCacheDB | null = null;
function cacheDb(): MediaCacheDB | null {
  if (typeof indexedDB === 'undefined') return null;
  mediaCacheDb ??= new MediaCacheDB();
  return mediaCacheDb;
}

const memoryUrls = new Map<string, string>();

async function cacheBlob(hash: string, blob: Blob): Promise<string> {
  const existing = memoryUrls.get(hash);
  if (existing) return existing;
  const url = URL.createObjectURL(blob);
  memoryUrls.set(hash, url);
  try {
    await cacheDb()?.media.put({
      hash, mimeType: blob.type, blob, cachedAt: Date.now(),
    });
  } catch {
    // Cache đầy/không khả dụng: vẫn phát từ bộ nhớ trong phiên này.
  }
  return url;
}

/**
 * Store media bytes once per content hash; returns the `media://` ref.
 * If the hash already exists server-side, uploads nothing (dedupe).
 */
export async function storeMediaByHash(
  userId: string,
  data: Uint8Array,
  mimeType: string,
): Promise<string> {
  const hash = await sha256Hex(data);
  const ref = toMediaRef(hash);
  // Seed local cache so the importing device plays instantly.
  await cacheBlob(hash, new Blob(
    [data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer],
    { type: mimeType },
  )).catch(() => undefined);

  const metaRef = doc(db, 'users', userId, 'media', hash);
  const existing = await getDoc(metaRef);
  if (existing.exists()) return ref;

  const chunks = splitBase64Chunks(bytesToBase64(data));
  const meta: MediaMeta = {
    hash,
    mimeType,
    size: data.byteLength,
    chunkCount: chunks.length,
    createdAt: new Date().toISOString(),
  };
  // Chunks first, meta last: a meta doc therefore always means complete.
  for (let start = 0; start < chunks.length; start += 400) {
    const batch = writeBatch(db);
    chunks.slice(start, start + 400).forEach((chunk, offset) => {
      batch.set(
        doc(db, 'users', userId, 'media', hash, 'chunks', String(start + offset)),
        { data: chunk },
      );
    });
    await batch.commit();
  }
  const metaBatch = writeBatch(db);
  metaBatch.set(metaRef, meta);
  await metaBatch.commit();
  return ref;
}

/** Resolve a media:// ref to a playable blob URL (cache → Firestore). */
export async function resolveMediaRef(
  ref: string,
  ownerId?: string,
): Promise<string | undefined> {
  if (!isMediaRef(ref)) return ref;
  const hash = mediaRefHash(ref);
  const inMemory = memoryUrls.get(hash);
  if (inMemory) return inMemory;

  try {
    const cached = await cacheDb()?.media.get(hash);
    if (cached?.blob) return cacheBlob(hash, cached.blob);
  } catch {
    // fall through to network
  }

  const uid = ownerId || auth.currentUser?.uid;
  if (!uid) return undefined;
  try {
    const metaSnap = await getDoc(doc(db, 'users', uid, 'media', hash));
    if (!metaSnap.exists()) return undefined;
    const meta = metaSnap.data() as MediaMeta;
    const chunksSnap = await getDocs(collection(db, 'users', uid, 'media', hash, 'chunks'));
    const parts: string[] = new Array(meta.chunkCount).fill('');
    chunksSnap.docs.forEach((chunkDoc) => {
      const index = Number(chunkDoc.id);
      if (Number.isInteger(index) && index >= 0 && index < parts.length) {
        parts[index] = String((chunkDoc.data() as { data?: string }).data || '');
      }
    });
    if (parts.some((part) => part === '')) return undefined;
    const bytes = base64ToBytes(parts.join(''));
    return cacheBlob(hash, new Blob(
      [bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer],
      { type: meta.mimeType || 'application/octet-stream' },
    ));
  } catch {
    return undefined;
  }
}

/** Replace every media:// ref in HTML with a resolved blob URL. */
export async function resolveMediaInHtml(
  html: string,
  ownerId?: string,
): Promise<string> {
  const hashes = findMediaRefs(html);
  if (hashes.length === 0) return html;
  let result = html;
  await Promise.all(hashes.map(async (hash) => {
    const url = await resolveMediaRef(toMediaRef(hash), ownerId);
    if (url) result = result.split(toMediaRef(hash)).join(url);
  }));
  return result;
}

/**
 * Rewrite embedded data-URL media in a card-like record to media:// refs,
 * uploading each unique blob once. Returns the rewritten record plus how
 * many blobs were externalized. Pure string surgery + store callback, so
 * tests can inject a fake store.
 */
export async function externalizeEmbeddedMedia<T extends Record<string, unknown>>(
  record: T,
  store: (data: Uint8Array, mimeType: string) => Promise<string>,
): Promise<{ record: T; externalized: number }> {
  const seen = new Map<string, string>();
  let externalized = 0;

  const replaceInString = async (value: string): Promise<string> => {
    const matches = Array.from(new Set(value.match(/data:(?:image|audio)\/[^"'\s)]+/g) || []));
    let result = value;
    for (const dataUrl of matches) {
      let ref = seen.get(dataUrl);
      if (!ref) {
        const parsed = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (!parsed) continue;
        ref = await store(base64ToBytes(parsed[2]), parsed[1]);
        seen.set(dataUrl, ref);
        externalized += 1;
      }
      result = result.split(dataUrl).join(ref);
    }
    return result;
  };

  const walk = async (value: unknown): Promise<unknown> => {
    if (typeof value === 'string') {
      return value.includes('data:') ? replaceInString(value) : value;
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const item of value) out.push(await walk(item));
      return out;
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) out[key] = await walk(item);
      return out;
    }
    return value;
  };

  return { record: (await walk(record)) as T, externalized };
}
