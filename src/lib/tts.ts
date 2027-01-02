// Giọng đọc đám mây phía trình duyệt.
// - Bấm đọc -> lấy MP3 từ /api/tts (cần đăng nhập), phát bằng Audio element.
// - Đoạn đã đọc được lưu đệm IndexedDB: lần sau phát ngay, kể cả ngoại tuyến.
// - Đám mây lỗi/ngoại tuyến/chưa đăng nhập -> tự rơi về giọng của máy,
//   việc đọc không bao giờ đứt.

export type TtsVoiceId = 'en-female' | 'en-male' | 'vi-female' | 'vi-male';

export const TTS_VOICE_OPTIONS: { id: TtsVoiceId; label: string; lang: 'en' | 'vi' }[] = [
  { id: 'en-female', label: 'Tiếng Anh · Nữ', lang: 'en' },
  { id: 'en-male', label: 'Tiếng Anh · Nam', lang: 'en' },
  { id: 'vi-female', label: 'Tiếng Việt · Nữ', lang: 'vi' },
  { id: 'vi-male', label: 'Tiếng Việt · Nam', lang: 'vi' },
];

export const isTtsVoiceId = (value: unknown): value is TtsVoiceId =>
  TTS_VOICE_OPTIONS.some((option) => option.id === value);

const VIETNAMESE_PATTERN =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

/**
 * Nhận ngôn ngữ để chọn giọng: có dấu tiếng Việt -> tiếng Việt;
 * còn lại (thuật ngữ tiếng Anh trên thẻ) -> tiếng Anh.
 */
export const detectSpeechLang = (text: string): 'en' | 'vi' =>
  VIETNAMESE_PATTERN.test(text) ? 'vi' : 'en';

export const cleanSpeechText = (text: string): string =>
  text
    .replace(/<[^>]+>/g, ' ')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/#+\s+/g, '')
    .replace(/`{1,3}[^`]*`{1,3}/g, ' ')
    .replace(/>\s+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** Cắt đoạn dài theo câu để mỗi lượt gọi máy chủ <= maxChars. */
export const chunkSpeechText = (text: string, maxChars = 500): string[] => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf('. ', maxChars);
    if (cut < maxChars * 0.4) cut = rest.lastIndexOf(' ', maxChars);
    if (cut <= 0) cut = maxChars;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
};

/** Khoá đệm ổn định theo nội dung + giọng + tốc độ. */
export const ttsCacheKey = (text: string, voice: TtsVoiceId, ratePercent: number): string => {
  const raw = `${voice}|${Math.round(ratePercent)}|${text}`;
  let hash = 5381;
  for (let i = 0; i < raw.length; i += 1) {
    hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
  }
  return `tts-${hash.toString(36)}-${raw.length}`;
};

// ---- Đệm IndexedDB (nhẹ, không thêm thư viện) ----

const DB_NAME = 'ankilearning-tts';
const STORE = 'clips';
const MAX_CACHED_CLIPS = 300;

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const cacheGet = async (key: string): Promise<Blob | null> => {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      request.onsuccess = () => resolve((request.result as Blob) || null);
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
};

const cachePut = async (key: string, blob: Blob): Promise<void> => {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      store.put(blob, key);
      const countRequest = store.count();
      countRequest.onsuccess = () => {
        if (countRequest.result > MAX_CACHED_CLIPS) {
          // Xoá bớt đoạn cũ nhất theo thứ tự khoá để đệm không phình vô hạn.
          const cursorRequest = store.openCursor();
          let removed = 0;
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (cursor && removed < 50) {
              cursor.delete();
              removed += 1;
              cursor.continue();
            }
          };
        }
      };
      store.transaction.oncomplete = () => resolve();
      store.transaction.onerror = () => resolve();
    });
  } catch {
    // Đệm lỗi không được làm hỏng việc đọc.
  }
};

// ---- Phát ----

export interface SpeakOptions {
  cloudEnabled: boolean;
  voiceEn: TtsVoiceId;
  voiceVi: TtsVoiceId;
  /** Tốc độ đọc: 0.7 - 1.3 (1 = bình thường). */
  rate: number;
  onStateChange?: (state: 'loading' | 'playing' | 'idle') => void;
}

let activeAudio: HTMLAudioElement | null = null;
let activeToken = 0;

export const stopSpeaking = () => {
  activeToken += 1;
  if (activeAudio) {
    activeAudio.pause();
    activeAudio.removeAttribute('src');
    activeAudio = null;
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
};

const speakWithDeviceVoice = (text: string, lang: 'en' | 'vi', rate: number, done: () => void) => {
  if (!('speechSynthesis' in window)) {
    done();
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang === 'vi' ? 'vi-VN' : 'en-US';
  utterance.rate = rate;
  utterance.onend = done;
  utterance.onerror = done;
  window.speechSynthesis.speak(utterance);
};

const fetchClip = async (text: string, voice: TtsVoiceId, ratePercent: number): Promise<Blob> => {
  const key = ttsCacheKey(text, voice, ratePercent);
  const cached = await cacheGet(key);
  if (cached) return cached;

  const { auth } = await import('../firebase');
  const idToken = (await auth.currentUser?.getIdToken()) || '';
  if (!idToken) throw new Error('Chưa đăng nhập');

  const response = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ text, voice, rate: ratePercent }),
  });
  if (!response.ok) throw new Error(`TTS HTTP ${response.status}`);
  const blob = await response.blob();
  if (blob.size === 0) throw new Error('Audio rỗng');
  void cachePut(key, blob);
  return blob;
};

const playBlob = (blob: Blob, token: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    activeAudio = audio;
    const finish = (error?: Error) => {
      URL.revokeObjectURL(url);
      if (activeAudio === audio) activeAudio = null;
      if (error) reject(error);
      else resolve();
    };
    audio.onended = () => finish();
    audio.onerror = () => finish(new Error('Không phát được audio'));
    if (token !== activeToken) {
      finish();
      return;
    }
    audio.play().catch((error) => finish(error as Error));
  });

/**
 * Đọc một đoạn: giọng đám mây trước, lỗi thì giọng máy.
 * Trả về hàm dừng. onStateChange báo loading/playing/idle cho nút bấm.
 */
export const speakText = (rawText: string, options: SpeakOptions): (() => void) => {
  const text = cleanSpeechText(rawText);
  const notify = options.onStateChange || (() => undefined);
  if (!text) {
    notify('idle');
    return () => undefined;
  }

  stopSpeaking();
  const token = activeToken;
  const lang = detectSpeechLang(text);
  const voice = lang === 'vi' ? options.voiceVi : options.voiceEn;
  const ratePercent = Math.round((options.rate - 1) * 100);

  const run = async () => {
    if (options.cloudEnabled) {
      try {
        notify('loading');
        for (const chunk of chunkSpeechText(text, 500)) {
          if (token !== activeToken) return;
          const blob = await fetchClip(chunk, voice, ratePercent);
          if (token !== activeToken) return;
          notify('playing');
          await playBlob(blob, token);
        }
        if (token === activeToken) notify('idle');
        return;
      } catch {
        if (token !== activeToken) return;
        // Rơi xuống giọng máy bên dưới.
      }
    }
    notify('playing');
    speakWithDeviceVoice(text, lang, options.rate, () => {
      if (token === activeToken) notify('idle');
    });
  };
  void run();

  return () => {
    stopSpeaking();
    notify('idle');
  };
};
