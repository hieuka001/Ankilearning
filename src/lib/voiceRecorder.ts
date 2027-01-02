// Ghi âm giọng người học để so sánh A/B với bản gốc (phát âm).
// - Phần thuần (chọn mime, máy trạng thái, định dạng thời lượng, mức âm lượng)
//   tách riêng để test bằng node:test, không cần trình duyệt.
// - createVoiceRecorder() là lớp bọc mỏng quanh getUserMedia + MediaRecorder.
// - Bản ghi chỉ nằm trên máy: Blob + object URL, không tải lên đâu cả.
//   Người gọi sở hữu `url` trả về và phải URL.revokeObjectURL khi bỏ.

export type VoiceRecorderErrorKind = 'denied' | 'unsupported' | 'unknown';

export const VOICE_RECORDER_ERROR_MESSAGES: Record<VoiceRecorderErrorKind, string> = {
  denied:
    'Trình duyệt chưa cho phép dùng micro. Anh mở cài đặt trang web (biểu tượng ổ khoá / chữ aA cạnh thanh địa chỉ), cho phép Micro rồi thử lại.',
  unsupported:
    'Thiết bị hoặc trình duyệt này chưa hỗ trợ ghi âm. Anh thử mở bằng Safari/Chrome bản mới và qua địa chỉ https.',
  unknown: 'Không ghi âm được lúc này. Anh thử lại sau ít phút.',
};

export class VoiceRecorderError extends Error {
  readonly kind: VoiceRecorderErrorKind;

  constructor(kind: VoiceRecorderErrorKind, message?: string) {
    super(message ?? VOICE_RECORDER_ERROR_MESSAGES[kind]);
    this.name = 'VoiceRecorderError';
    this.kind = kind;
  }
}

/** Phân loại lỗi từ getUserMedia/MediaRecorder thành 3 nhóm để hiện hướng dẫn. */
export const classifyRecorderError = (error: unknown): VoiceRecorderErrorKind => {
  if (error instanceof VoiceRecorderError) return error.kind;
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (
    name === 'NotSupportedError' ||
    name === 'NotFoundError' ||
    name === 'OverconstrainedError' ||
    name === 'NotReadableError'
  ) {
    return 'unsupported';
  }
  return 'unknown';
};

// ---- Chọn định dạng ghi ----

/**
 * Thứ tự ưu tiên: mp4 trước (Safari/iOS chỉ ghi được mp4/AAC và cũng phát
 * lại được ngay), rồi webm/opus (Chrome/Android), webm thường, cuối cùng
 * '' = để trình duyệt tự chọn mặc định.
 */
export const MIME_TYPE_CANDIDATES = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'] as const;

export const pickMimeType = (isTypeSupported: (mimeType: string) => boolean): string => {
  for (const candidate of MIME_TYPE_CANDIDATES) {
    try {
      if (isTypeSupported(candidate)) return candidate;
    } catch {
      // Một số trình duyệt ném lỗi với chuỗi lạ — bỏ qua, thử ứng viên kế.
    }
  }
  return '';
};

// ---- Máy trạng thái (thuần) ----

export type RecorderStatus =
  | 'idle'
  | 'requesting'
  | 'recording'
  | 'recorded'
  | 'playing-own'
  | 'playing-original'
  | 'error';

export interface RecorderState {
  status: RecorderStatus;
  /** Đã có bản ghi để nghe lại chưa (quyết định quay về đâu sau khi phát bản gốc). */
  hasRecording: boolean;
  errorKind: VoiceRecorderErrorKind | null;
}

export type RecorderEvent =
  | { type: 'REQUEST' }
  | { type: 'STARTED' }
  | { type: 'STOP' }
  | { type: 'PLAY_OWN' }
  | { type: 'PLAY_ORIGINAL' }
  | { type: 'PAUSE' }
  | { type: 'PLAYBACK_ENDED' }
  | { type: 'DELETE' }
  | { type: 'DISMISS_ERROR' }
  | { type: 'RESET' }
  | { type: 'ERROR'; kind: VoiceRecorderErrorKind };

export const initialRecorderState: RecorderState = {
  status: 'idle',
  hasRecording: false,
  errorKind: null,
};

const afterPlayback = (state: RecorderState): RecorderState => ({
  status: state.hasRecording ? 'recorded' : 'idle',
  hasRecording: state.hasRecording,
  errorKind: null,
});

/**
 * Chuyển trạng thái ghi/phát. Sự kiện không hợp lệ ở trạng thái hiện tại
 * trả về nguyên trạng thái cũ (cùng tham chiếu) thay vì ném lỗi — giao diện
 * bấm nhanh hai lần không làm hỏng luồng.
 */
export const recorderReducer = (state: RecorderState, event: RecorderEvent): RecorderState => {
  switch (event.type) {
    case 'REQUEST':
      // Bắt đầu ghi mới / ghi lại: từ idle, đã ghi xong, đang phát, hoặc lỗi.
      if (
        state.status === 'idle' ||
        state.status === 'recorded' ||
        state.status === 'playing-own' ||
        state.status === 'playing-original' ||
        state.status === 'error'
      ) {
        return { status: 'requesting', hasRecording: state.hasRecording, errorKind: null };
      }
      return state;
    case 'STARTED':
      return state.status === 'requesting'
        ? { status: 'recording', hasRecording: state.hasRecording, errorKind: null }
        : state;
    case 'STOP':
      return state.status === 'recording'
        ? { status: 'recorded', hasRecording: true, errorKind: null }
        : state;
    case 'PLAY_OWN':
      if (
        state.hasRecording &&
        (state.status === 'recorded' || state.status === 'playing-original')
      ) {
        return { status: 'playing-own', hasRecording: true, errorKind: null };
      }
      return state;
    case 'PLAY_ORIGINAL':
      if (
        state.status === 'idle' ||
        state.status === 'recorded' ||
        state.status === 'playing-own' ||
        state.status === 'error'
      ) {
        return { status: 'playing-original', hasRecording: state.hasRecording, errorKind: null };
      }
      return state;
    case 'PAUSE':
    case 'PLAYBACK_ENDED':
      return state.status === 'playing-own' || state.status === 'playing-original'
        ? afterPlayback(state)
        : state;
    case 'DELETE':
      if (
        state.status === 'recorded' ||
        state.status === 'playing-own' ||
        state.status === 'playing-original' ||
        state.status === 'error'
      ) {
        return { status: 'idle', hasRecording: false, errorKind: null };
      }
      return state;
    case 'DISMISS_ERROR':
      return state.status === 'error' ? afterPlayback(state) : state;
    case 'RESET':
      return state.status === 'idle' && !state.hasRecording && !state.errorKind
        ? state
        : { status: 'idle', hasRecording: false, errorKind: null };
    case 'ERROR':
      // Lỗi có thể đến bất cứ lúc nào (xin quyền, đang ghi, đang phát).
      return { status: 'error', hasRecording: state.hasRecording, errorKind: event.kind };
    default:
      return state;
  }
};

// ---- Tiện ích thuần ----

/** Giây -> "m:ss" (65 -> "1:05"). Âm/NaN -> "0:00". */
export const formatDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
};

/**
 * Mức âm lượng 0..1 từ dữ liệu miền thời gian của AnalyserNode
 * (getByteTimeDomainData: im lặng = 128). Tính RMS quanh 128 rồi kẹp 0..1.
 */
export const levelFromAnalyserData = (data: Uint8Array): number => {
  if (data.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < data.length; i += 1) {
    const normalized = (data[i] - 128) / 128;
    sumSquares += normalized * normalized;
  }
  const rms = Math.sqrt(sumSquares / data.length);
  return Math.min(1, Math.max(0, rms));
};

export interface RecordingSupportEnv {
  navigator?: { mediaDevices?: { getUserMedia?: unknown } } | null;
  MediaRecorder?: unknown;
}

/** Kiểm tra môi trường có ghi âm được không; truyền env giả để test. */
export const isRecordingSupported = (env?: RecordingSupportEnv): boolean => {
  const scope: RecordingSupportEnv =
    env ?? (globalThis as unknown as RecordingSupportEnv);
  return (
    typeof scope.MediaRecorder === 'function' &&
    typeof scope.navigator?.mediaDevices?.getUserMedia === 'function'
  );
};

// ---- Lớp bọc trình duyệt ----

export interface RecordingResult {
  blob: Blob;
  /** Object URL của blob — người gọi phải revoke khi không dùng nữa. */
  url: string;
  durationMs: number;
  mimeType: string;
}

export interface VoiceRecorderOptions {
  /** Mức âm lượng 0..1 trong lúc ghi (để vẽ thanh level). */
  onLevel?: (level: number) => void;
}

export interface VoiceRecorder {
  start: () => Promise<void>;
  stop: () => Promise<RecordingResult>;
  /** Huỷ ghi dở / giải phóng micro; an toàn khi gọi nhiều lần. */
  dispose: () => void;
  readonly isRecording: boolean;
}

export const createVoiceRecorder = (options: VoiceRecorderOptions = {}): VoiceRecorder => {
  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let chunks: Blob[] = [];
  let startedAt = 0;
  let pickedMimeType = '';
  let audioContext: AudioContext | null = null;
  let levelFrame = 0;

  const stopLevelMeter = () => {
    if (levelFrame) cancelAnimationFrame(levelFrame);
    levelFrame = 0;
    if (audioContext) {
      void audioContext.close().catch(() => undefined);
      audioContext = null;
    }
  };

  const releaseStream = () => {
    stopLevelMeter();
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
  };

  const startLevelMeter = (mediaStream: MediaStream) => {
    if (!options.onLevel) return;
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) return;
      audioContext = new AudioContextCtor();
      const source = audioContext.createMediaStreamSource(mediaStream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        options.onLevel?.(levelFromAnalyserData(data));
        levelFrame = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Thanh level hỏng không được làm hỏng việc ghi.
      stopLevelMeter();
    }
  };

  const start = async (): Promise<void> => {
    if (recorder && recorder.state !== 'inactive') {
      throw new VoiceRecorderError('unknown', 'Đang ghi âm rồi.');
    }
    if (!isRecordingSupported()) {
      throw new VoiceRecorderError('unsupported');
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      throw new VoiceRecorderError(classifyRecorderError(error));
    }
    try {
      pickedMimeType = pickMimeType((mime) => MediaRecorder.isTypeSupported(mime));
      recorder = new MediaRecorder(
        stream,
        pickedMimeType ? { mimeType: pickedMimeType } : undefined,
      );
    } catch (error) {
      releaseStream();
      throw new VoiceRecorderError(classifyRecorderError(error));
    }
    chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    startedAt = Date.now();
    recorder.start();
    startLevelMeter(stream);
  };

  const stop = (): Promise<RecordingResult> =>
    new Promise((resolve, reject) => {
      if (!recorder || recorder.state === 'inactive') {
        reject(new VoiceRecorderError('unknown', 'Chưa bắt đầu ghi âm.'));
        return;
      }
      const active = recorder;
      const durationMs = Math.max(0, Date.now() - startedAt);
      active.onstop = () => {
        const mimeType = active.mimeType || pickedMimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mimeType });
        chunks = [];
        recorder = null;
        releaseStream();
        resolve({ blob, url: URL.createObjectURL(blob), durationMs, mimeType });
      };
      active.onerror = () => {
        recorder = null;
        releaseStream();
        reject(new VoiceRecorderError('unknown'));
      };
      try {
        active.stop();
      } catch (error) {
        recorder = null;
        releaseStream();
        reject(new VoiceRecorderError(classifyRecorderError(error)));
      }
    });

  const dispose = () => {
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.onerror = null;
      try {
        recorder.stop();
      } catch {
        // Đã dừng rồi thì thôi.
      }
    }
    recorder = null;
    chunks = [];
    releaseStream();
  };

  return {
    start,
    stop,
    dispose,
    get isRecording() {
      return !!recorder && recorder.state === 'recording';
    },
  };
};
