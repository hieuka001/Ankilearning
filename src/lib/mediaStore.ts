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
  collection, doc, documentId, getDoc, getDocs, query, where, writeBatch,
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

export interface QueuedMediaRecord {
  hash: string;
  userId: string;
  mimeType: string;
  size: number;
  blob: Blob;
  state: 'pending' | 'done' | 'failed';
  attempts: number;
  createdAt: number;
}

class MediaCacheDB extends Dexie {
  media!: Table<CachedMediaRecord, string>;
  queue!: Table<QueuedMediaRecord, string>;
  constructor() {
    super('ankilearning-media-cache');
    this.version(1).stores({ media: '&hash,cachedAt' });
    // v2 (2027-01-02): hàng đợi tải media bền vững — đóng/mở lại app vẫn
    // tiếp tục đồng bộ, không tải lại từ đầu. Bản ghi 'done' kiêm cache.
    this.version(2).stores({
      media: '&hash,cachedAt',
      queue: '&hash,[userId+state],createdAt',
    });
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

// ---- Hàng đợi tải media nền (sửa treo nhập Destination 2027-01-02) ----
// Trước đây mỗi file chờ tuần tự: kiểm tra tồn tại + ghi chunks + ghi meta
// (≥3 vòng mạng/file × 3.114 file trên 4G = >10 phút, thẻ chưa ghi được).
// Nay: nhập chỉ băm + xếp hàng vào IndexedDB rồi trả tham chiếu ngay; thẻ
// ghi trước, media tải nền song song 8 luồng, kiểm tra tồn tại theo lô 30,
// chunks+meta ghi trong MỘT batch nguyên tử, lỗi thì thử lại có giãn cách,
// đóng app mở lại tự tiếp tục từ hàng đợi đã lưu.

export const MEDIA_UPLOAD_CONCURRENCY = 8;

export interface MediaSyncProgress {
  /** Tổng file của đợt đồng bộ hiện tại (chụp lúc bắt đầu đợt). */
  total: number;
  done: number;
  pending: number;
  failed: number;
  active: boolean;
  paused: boolean;
  /** Thông báo lỗi tiếng Việt khi phải dừng (hạn mức/quyền/mạng). */
  error?: string;
  /** Ước lượng giây còn lại theo tốc độ đợt này. */
  etaSeconds?: number;
}

let syncProgress: MediaSyncProgress = {
  total: 0, done: 0, pending: 0, failed: 0, active: false, paused: false,
};
const syncListeners = new Set<(progress: MediaSyncProgress) => void>();
let lastEmitAt = 0;

function emitSyncProgress(force = false) {
  const now = Date.now();
  if (!force && now - lastEmitAt < 250) return;
  lastEmitAt = now;
  const snapshot = { ...syncProgress };
  syncListeners.forEach((listener) => listener(snapshot));
}

export function subscribeMediaSync(
  listener: (progress: MediaSyncProgress) => void,
): () => void {
  syncListeners.add(listener);
  listener({ ...syncProgress });
  return () => syncListeners.delete(listener);
}

export function getMediaSyncProgress(): MediaSyncProgress {
  return { ...syncProgress };
}

/** Run async workers over items with bounded concurrency. Pure/testable. */
export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        await worker(items[index], index);
      }
    },
  );
  await Promise.all(lanes);
}

export function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const knownQueuedHashes = new Set<string>();
let processorRunning = false;
let processorUserId: string | null = null;
let runStartedAt = 0;

function friendlySyncError(error: unknown): string {
  const code = String((error as { code?: string })?.code || '');
  if (code.includes('resource-exhausted')) {
    return 'Kho lưu trữ đã chạm hạn mức miễn phí hôm nay — media còn lại sẽ tự đồng bộ tiếp khi hạn mức mở lại, thẻ vẫn học được.';
  }
  if (code.includes('permission-denied')) {
    return 'Máy chủ từ chối ghi media (quyền truy cập) — bấm Tiếp tục để thử lại sau khi kiểm tra đăng nhập.';
  }
  return 'Mạng gián đoạn khi đồng bộ media — bấm Tiếp tục khi có mạng ổn định.';
}

function isFatalSyncError(error: unknown): boolean {
  const code = String((error as { code?: string })?.code || '');
  return code.includes('resource-exhausted') || code.includes('permission-denied');
}

async function uploadQueuedMedia(record: QueuedMediaRecord): Promise<void> {
  const data = new Uint8Array(await record.blob.arrayBuffer());
  const chunks = splitBase64Chunks(bytesToBase64(data));
  const meta: MediaMeta = {
    hash: record.hash,
    mimeType: record.mimeType,
    size: record.size,
    chunkCount: chunks.length,
    createdAt: new Date(record.createdAt).toISOString(),
  };
  // Một batch nguyên tử cho chunks + meta: meta tồn tại ⇔ media đầy đủ,
  // và chỉ 1 vòng mạng/file thay vì 2-3 như trước.
  for (let start = 0; start < chunks.length; start += 400) {
    const batch = writeBatch(db);
    chunks.slice(start, start + 400).forEach((chunk, offset) => {
      batch.set(
        doc(db, 'users', record.userId, 'media', record.hash, 'chunks', String(start + offset)),
        { data: chunk },
      );
    });
    if (start + 400 >= chunks.length) {
      batch.set(doc(db, 'users', record.userId, 'media', record.hash), meta);
    }
    await batch.commit();
  }
}

async function processMediaQueue(userId: string): Promise<void> {
  const queueDb = cacheDb();
  if (!queueDb || processorRunning) return;
  processorRunning = true;
  processorUserId = userId;
  try {
    const pendingCount = await queueDb.queue
      .where('[userId+state]').equals([userId, 'pending']).count();
    if (pendingCount === 0) return;
    if (!syncProgress.active) {
      syncProgress = {
        total: pendingCount, done: 0, pending: pendingCount,
        failed: 0, active: true, paused: syncProgress.paused,
      };
      runStartedAt = Date.now();
    }
    emitSyncProgress(true);

    while (!syncProgress.paused) {
      const batch = await queueDb.queue
        .where('[userId+state]').equals([userId, 'pending'])
        .limit(240)
        .toArray();
      if (batch.length === 0) break;

      // Kiểm tra tồn tại theo lô 30 hash/lượt hỏi thay vì 1 lượt/file:
      // nhập lại cùng bộ thẻ gần như không tốn vòng mạng nào cho media cũ.
      const existing = new Set<string>();
      for (const hashes of chunkArray(batch.map((r) => r.hash), 30)) {
        const snap = await getDocs(query(
          collection(db, 'users', userId, 'media'),
          where(documentId(), 'in', hashes),
        ));
        snap.docs.forEach((d) => existing.add(d.id));
      }
      const alreadyThere = batch.filter((r) => existing.has(r.hash));
      if (alreadyThere.length > 0) {
        await queueDb.queue.bulkPut(
          alreadyThere.map((r) => ({ ...r, state: 'done' as const })),
        );
        syncProgress.done += alreadyThere.length;
        syncProgress.pending = Math.max(0, syncProgress.pending - alreadyThere.length);
        emitSyncProgress();
      }

      const missing = batch.filter((r) => !existing.has(r.hash));
      let fatal: unknown = null;
      await runWithConcurrency(missing, MEDIA_UPLOAD_CONCURRENCY, async (record) => {
        if (syncProgress.paused || fatal) return;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await uploadQueuedMedia(record);
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            if (isFatalSyncError(error)) break;
            await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
          }
        }
        if (lastError) {
          if (isFatalSyncError(lastError)) {
            fatal = lastError;
            return;
          }
          await queueDb.queue.update(record.hash, {
            state: 'failed', attempts: record.attempts + 1,
          }).catch(() => undefined);
          syncProgress.failed += 1;
        } else {
          await queueDb.queue.update(record.hash, { state: 'done' }).catch(() => undefined);
          syncProgress.done += 1;
        }
        syncProgress.pending = Math.max(0, syncProgress.pending - 1);
        const elapsed = (Date.now() - runStartedAt) / 1000;
        if (syncProgress.done > 0 && elapsed > 2) {
          syncProgress.etaSeconds = Math.round(
            (syncProgress.pending / syncProgress.done) * elapsed,
          );
        }
        emitSyncProgress();
      });
      if (fatal) {
        syncProgress.paused = true;
        syncProgress.error = friendlySyncError(fatal);
        emitSyncProgress(true);
        break;
      }
    }
  } catch (error) {
    syncProgress.error = friendlySyncError(error);
    syncProgress.paused = true;
    emitSyncProgress(true);
  } finally {
    processorRunning = false;
    const remaining = await cacheDb()?.queue
      .where('[userId+state]').equals([userId, 'pending']).count()
      .catch(() => 0) ?? 0;
    syncProgress.pending = remaining;
    if (remaining === 0 && !syncProgress.paused) {
      syncProgress.active = false;
      syncProgress.etaSeconds = 0;
    }
    emitSyncProgress(true);
    // File mới xếp hàng trong lúc đợt này kết thúc -> chạy tiếp ngay.
    if (remaining > 0 && !syncProgress.paused) {
      void processMediaQueue(userId);
    }
  }
}

export function pauseMediaSync() {
  syncProgress.paused = true;
  emitSyncProgress(true);
}

export async function resumeMediaSync(userId?: string) {
  const uid = userId || processorUserId || auth.currentUser?.uid;
  if (!uid) return;
  syncProgress.paused = false;
  syncProgress.error = undefined;
  // File lỗi mạng trước đây quay lại hàng đợi.
  const queueDb = cacheDb();
  if (queueDb) {
    const failed = await queueDb.queue
      .where('[userId+state]').equals([uid, 'failed']).toArray()
      .catch(() => [] as QueuedMediaRecord[]);
    if (failed.length > 0) {
      await queueDb.queue.bulkPut(failed.map((r) => ({ ...r, state: 'pending' as const })));
      syncProgress.pending += failed.length;
      syncProgress.total += failed.length;
      syncProgress.failed = 0;
    }
  }
  emitSyncProgress(true);
  void processMediaQueue(uid);
}

/** Gọi khi app mở/đăng nhập: tiếp tục hàng đợi còn dở từ phiên trước. */
export function initMediaUploadQueue(userId: string) {
  processorUserId = userId;
  void (async () => {
    const queueDb = cacheDb();
    if (!queueDb) return;
    const pending = await queueDb.queue
      .where('[userId+state]').equals([userId, 'pending']).count()
      .catch(() => 0);
    if (pending > 0) {
      syncProgress = {
        total: pending, done: 0, pending, failed: 0,
        active: true, paused: false,
      };
      emitSyncProgress(true);
      void processMediaQueue(userId);
    }
  })();
}

/**
 * Xếp media vào hàng đợi bền vững và trả tham chiếu NGAY — không chờ mạng.
 * Thẻ ghi được trước, media đồng bộ nền; đóng app mở lại tự tiếp tục.
 */
export async function queueMediaByHash(
  userId: string,
  data: Uint8Array,
  mimeType: string,
): Promise<string> {
  const hash = await sha256Hex(data);
  const ref = toMediaRef(hash);
  const knownKey = `${userId}:${hash}`;
  if (knownQueuedHashes.has(knownKey)) return ref;
  knownQueuedHashes.add(knownKey);

  const blob = new Blob(
    [data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer],
    { type: mimeType },
  );
  if (!memoryUrls.has(hash)) memoryUrls.set(hash, URL.createObjectURL(blob));

  const queueDb = cacheDb();
  if (queueDb) {
    try {
      await queueDb.queue.add({
        hash, userId, mimeType, size: data.byteLength, blob,
        state: 'pending', attempts: 0, createdAt: Date.now(),
      });
      if (syncProgress.active) {
        syncProgress.total += 1;
        syncProgress.pending += 1;
        emitSyncProgress();
      }
    } catch {
      // Đã có trong hàng đợi/cache từ lần nhập trước — khử trùng theo hash.
    }
  }
  void processMediaQueue(userId);
  return ref;
}

/**
 * Store media bytes once per content hash; returns the `media://` ref.
 * Giờ là xếp hàng nền (xem queueMediaByHash) — không còn chờ tải xong.
 */
export async function storeMediaByHash(
  userId: string,
  data: Uint8Array,
  mimeType: string,
): Promise<string> {
  return queueMediaByHash(userId, data, mimeType);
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
    const queued = await cacheDb()?.queue.get(hash);
    if (queued?.blob) return cacheBlob(hash, queued.blob);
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
