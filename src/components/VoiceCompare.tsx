import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { Loader2, Mic, MicOff, Pause, Play, RotateCcw, Square, Trash2, TriangleAlert, Volume2 } from 'lucide-react';
import { useSettings } from '../contexts/SettingsContext';
import { speakText } from '../lib/tts';
import {
  VOICE_RECORDER_ERROR_MESSAGES,
  classifyRecorderError,
  createVoiceRecorder,
  formatDuration,
  initialRecorderState,
  isRecordingSupported,
  recorderReducer,
  type RecordingResult,
  type VoiceRecorder,
} from '../lib/voiceRecorder';

export interface VoiceCompareProps {
  /** File âm thanh bản gốc của thẻ (ưu tiên cao nhất khi nghe bản gốc). */
  originalAudioSrc?: string;
  /** Chữ để đọc bản gốc bằng TTS sẵn có khi không có file/onPlayTts. */
  ttsText?: string;
  /**
   * Cách phát bản gốc do nơi gọi tự lo (khi không có originalAudioSrc).
   * Lưu ý: component không dừng được lượt phát này — bấm lại chỉ đổi trạng thái nút.
   */
  onPlayTts?: () => void;
  className?: string;
}

/**
 * Ghi âm giọng người học rồi nghe so sánh A/B với bản gốc.
 * Bản ghi chỉ nằm trên máy (object URL), xoá/đổi thẻ/rời trang là huỷ.
 * Cần nằm trong SettingsProvider (như SpeechButton) để dùng giọng TTS đã chọn.
 */
export const VoiceCompare: React.FC<VoiceCompareProps> = ({
  originalAudioSrc,
  ttsText,
  onPlayTts,
  className,
}) => {
  const { settings } = useSettings();
  const [supported] = useState(() => isRecordingSupported());
  const [state, dispatch] = useReducer(recorderReducer, initialRecorderState);
  const [recording, setRecording] = useState<RecordingResult | null>(null);
  const [level, setLevel] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);

  const recorderRef = useRef<VoiceRecorder | null>(null);
  const recordingRef = useRef<RecordingResult | null>(null);
  const ownAudioRef = useRef<HTMLAudioElement | null>(null);
  const originalAudioRef = useRef<HTMLAudioElement | null>(null);
  const stopTtsRef = useRef<(() => void) | null>(null);
  const timerRef = useRef<number | null>(null);
  const stoppingRef = useRef(false);

  const hasOriginal = Boolean(originalAudioSrc || onPlayTts || ttsText?.trim());
  const { status } = state;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const pauseOwn = useCallback(() => {
    ownAudioRef.current?.pause();
  }, []);

  const pauseOriginal = useCallback(() => {
    originalAudioRef.current?.pause();
    stopTtsRef.current?.();
    stopTtsRef.current = null;
  }, []);

  const discardRecording = useCallback(() => {
    pauseOwn();
    if (recordingRef.current) URL.revokeObjectURL(recordingRef.current.url);
    recordingRef.current = null;
    setRecording(null);
  }, [pauseOwn]);

  // Đổi thẻ (src/chữ gốc đổi) thì bản ghi cũ không còn ý nghĩa: xoá sạch.
  const cardKey = `${originalAudioSrc ?? ''}|${ttsText ?? ''}`;
  const cardKeyRef = useRef(cardKey);
  useEffect(() => {
    if (cardKeyRef.current === cardKey) return;
    cardKeyRef.current = cardKey;
    clearTimer();
    recorderRef.current?.dispose();
    recorderRef.current = null;
    pauseOriginal();
    discardRecording();
    setLevel(0);
    setElapsedSec(0);
    dispatch({ type: 'RESET' });
  }, [cardKey, clearTimer, discardRecording, pauseOriginal]);

  // Rời trang: tắt micro, dừng phát, huỷ object URL.
  useEffect(
    () => () => {
      clearTimer();
      recorderRef.current?.dispose();
      ownAudioRef.current?.pause();
      originalAudioRef.current?.pause();
      stopTtsRef.current?.();
      if (recordingRef.current) URL.revokeObjectURL(recordingRef.current.url);
    },
    [clearTimer],
  );

  const startRecording = useCallback(async () => {
    pauseOwn();
    pauseOriginal();
    dispatch({ type: 'REQUEST' });
    setLevel(0);
    setElapsedSec(0);
    const recorder = createVoiceRecorder({ onLevel: setLevel });
    recorderRef.current = recorder;
    try {
      await recorder.start();
    } catch (error) {
      recorder.dispose();
      if (recorderRef.current === recorder) recorderRef.current = null;
      dispatch({ type: 'ERROR', kind: classifyRecorderError(error) });
      return;
    }
    dispatch({ type: 'STARTED' });
    const startedAt = Date.now();
    clearTimer();
    timerRef.current = window.setInterval(() => {
      setElapsedSec((Date.now() - startedAt) / 1000);
    }, 200);
  }, [clearTimer, pauseOriginal, pauseOwn]);

  const stopRecording = useCallback(async () => {
    const recorder = recorderRef.current;
    if (!recorder || stoppingRef.current) return;
    stoppingRef.current = true;
    clearTimer();
    try {
      const result = await recorder.stop();
      // Ghi lại thành công mới thay bản cũ (ghi lỗi thì bản cũ vẫn còn).
      if (recordingRef.current) URL.revokeObjectURL(recordingRef.current.url);
      recordingRef.current = result;
      setRecording(result);
      dispatch({ type: 'STOP' });
    } catch (error) {
      dispatch({ type: 'ERROR', kind: classifyRecorderError(error) });
    } finally {
      stoppingRef.current = false;
      setLevel(0);
      if (recorderRef.current === recorder) recorderRef.current = null;
    }
  }, [clearTimer]);

  const toggleOwn = useCallback(() => {
    if (status === 'playing-own') {
      pauseOwn();
      dispatch({ type: 'PAUSE' });
      return;
    }
    if (!recording) return;
    pauseOriginal();
    if (!ownAudioRef.current) {
      ownAudioRef.current = new Audio();
      ownAudioRef.current.onended = () => dispatch({ type: 'PLAYBACK_ENDED' });
    }
    const audio = ownAudioRef.current;
    if (audio.src !== recording.url) audio.src = recording.url;
    if (audio.ended) audio.currentTime = 0;
    dispatch({ type: 'PLAY_OWN' });
    audio.play().catch(() => dispatch({ type: 'PLAYBACK_ENDED' }));
  }, [pauseOriginal, pauseOwn, recording, status]);

  const toggleOriginal = useCallback(() => {
    if (status === 'playing-original') {
      pauseOriginal();
      dispatch({ type: 'PAUSE' });
      return;
    }
    pauseOwn();
    dispatch({ type: 'PLAY_ORIGINAL' });
    if (originalAudioSrc) {
      if (!originalAudioRef.current) {
        originalAudioRef.current = new Audio();
        originalAudioRef.current.onended = () => dispatch({ type: 'PLAYBACK_ENDED' });
      }
      const audio = originalAudioRef.current;
      if (audio.src !== originalAudioSrc) audio.src = originalAudioSrc;
      if (audio.ended) audio.currentTime = 0;
      audio.play().catch(() => dispatch({ type: 'PLAYBACK_ENDED' }));
      return;
    }
    if (onPlayTts) {
      try {
        onPlayTts();
      } catch {
        dispatch({ type: 'PLAYBACK_ENDED' });
      }
      return;
    }
    if (ttsText?.trim()) {
      stopTtsRef.current = speakText(ttsText, {
        cloudEnabled: settings.cloudVoice,
        voiceEn: settings.voiceEn,
        voiceVi: settings.voiceVi,
        rate: settings.speechRate,
        onStateChange: (ttsState) => {
          if (ttsState === 'idle') dispatch({ type: 'PLAYBACK_ENDED' });
        },
      });
    }
  }, [onPlayTts, originalAudioSrc, pauseOriginal, pauseOwn, settings, status, ttsText]);

  const deleteRecording = useCallback(() => {
    discardRecording();
    dispatch({ type: 'DELETE' });
  }, [discardRecording]);

  const buttonBase =
    'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-medium transition active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-60';
  const primaryButton = `${buttonBase} bg-primary text-primary-foreground`;
  const outlineButton = `${buttonBase} border border-border bg-background text-foreground`;

  const originalButton = (big: boolean) => (
    <button
      type="button"
      onClick={toggleOriginal}
      aria-pressed={status === 'playing-original'}
      aria-label="Nghe bản gốc"
      className={
        big
          ? `${buttonBase} h-16 flex-col gap-0.5 px-2 ${
              status === 'playing-original'
                ? 'bg-primary text-primary-foreground'
                : 'border border-border bg-muted/60 text-foreground'
            }`
          : outlineButton
      }
    >
      {status === 'playing-original' ? (
        <Pause className="h-5 w-5" aria-hidden />
      ) : (
        <Volume2 className="h-5 w-5" aria-hidden />
      )}
      <span>{big ? 'Bản gốc' : 'Nghe bản gốc'}</span>
      {big && (
        <span className="text-xs font-normal opacity-80">
          {status === 'playing-original' ? 'Đang phát…' : 'Nghe bản gốc'}
        </span>
      )}
    </button>
  );

  return (
    <section
      aria-label="Ghi âm và so sánh phát âm"
      className={`w-full space-y-3 rounded-2xl border border-border bg-card p-3 sm:p-4 ${className ?? ''}`}
    >
      <div className="flex items-center gap-2">
        <Mic className="h-5 w-5 text-primary" aria-hidden />
        <h3 className="text-sm font-semibold text-foreground">Luyện phát âm</h3>
      </div>

      {!supported && (
        <div className="flex items-start gap-2 rounded-xl bg-muted/60 p-3 text-sm text-foreground">
          <MicOff className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <p>{VOICE_RECORDER_ERROR_MESSAGES.unsupported}</p>
        </div>
      )}

      {status === 'error' && state.errorKind && (
        <div
          role="alert"
          className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground"
        >
          <p className="flex items-start gap-2">
            <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
            <span>{VOICE_RECORDER_ERROR_MESSAGES[state.errorKind]}</span>
          </p>
          {state.errorKind === 'denied' && (
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>Mở cài đặt trang web cạnh thanh địa chỉ của trình duyệt.</li>
              <li>Chọn Micro → Cho phép.</li>
              <li>Quay lại đây và bấm Thử lại.</li>
            </ol>
          )}
          <div className="flex gap-2">
            {supported && state.errorKind !== 'unsupported' && (
              <button type="button" onClick={() => void startRecording()} className={`${primaryButton} flex-1`}>
                <Mic className="h-4 w-4" aria-hidden />
                Thử lại
              </button>
            )}
            <button
              type="button"
              onClick={() => dispatch({ type: 'DISMISS_ERROR' })}
              className={`${outlineButton} flex-1`}
            >
              Đóng
            </button>
          </div>
        </div>
      )}

      {supported && status === 'requesting' && (
        <button type="button" disabled className={`${primaryButton} h-12 w-full`}>
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
          Đang xin quyền micro…
        </button>
      )}

      {supported && status === 'recording' && (
        <div className="space-y-3">
          <div className="flex items-center justify-center gap-2">
            <span className="h-3 w-3 animate-pulse rounded-full bg-red-500" aria-hidden />
            <span className="text-2xl font-semibold tabular-nums text-foreground">
              {formatDuration(elapsedSec)}
            </span>
            <span className="text-sm text-muted-foreground">Đang ghi…</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
            <div
              className="h-full rounded-full bg-red-500 transition-[width] duration-100"
              style={{ width: `${Math.round(level * 100)}%` }}
            />
          </div>
          <button
            type="button"
            onClick={() => void stopRecording()}
            className={`${buttonBase} h-12 w-full bg-red-600 text-white`}
          >
            <Square className="h-5 w-5" aria-hidden />
            Dừng
          </button>
        </div>
      )}

      {supported && (status === 'idle' || status === 'playing-original') && !recording && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void startRecording()}
            className={`${primaryButton} h-12 w-full text-base`}
          >
            <Mic className="h-5 w-5" aria-hidden />
            Ghi âm
          </button>
          {hasOriginal && <div className="[&>button]:w-full">{originalButton(false)}</div>}
        </div>
      )}

      {recording && status !== 'recording' && status !== 'requesting' && status !== 'error' && (
        <div className="space-y-2">
          <div className={`grid gap-2 ${hasOriginal ? 'grid-cols-2' : 'grid-cols-1'}`}>
            <button
              type="button"
              onClick={toggleOwn}
              aria-pressed={status === 'playing-own'}
              aria-label="Nghe lại giọng của anh"
              className={`${buttonBase} h-16 flex-col gap-0.5 px-2 ${
                status === 'playing-own'
                  ? 'bg-primary text-primary-foreground'
                  : 'border border-border bg-muted/60 text-foreground'
              }`}
            >
              {status === 'playing-own' ? (
                <Pause className="h-5 w-5" aria-hidden />
              ) : (
                <Play className="h-5 w-5" aria-hidden />
              )}
              <span>Giọng của anh</span>
              <span className="text-xs font-normal opacity-80">
                {status === 'playing-own'
                  ? 'Đang phát…'
                  : `Nghe lại · ${formatDuration(recording.durationMs / 1000)}`}
              </span>
            </button>
            {hasOriginal && originalButton(true)}
          </div>
          <div className="flex gap-2">
            {supported && (
              <button
                type="button"
                onClick={() => void startRecording()}
                className={`${outlineButton} flex-1`}
              >
                <RotateCcw className="h-4 w-4" aria-hidden />
                Ghi lại
              </button>
            )}
            <button
              type="button"
              onClick={deleteRecording}
              className={`${outlineButton} flex-1 text-destructive`}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              Xoá bản ghi
            </button>
          </div>
        </div>
      )}

      {!supported && hasOriginal && status !== 'error' && (
        <div className="[&>button]:w-full">{originalButton(false)}</div>
      )}

      <p className="text-xs text-muted-foreground">
        Bản ghi chỉ nằm trên máy của anh, không tải lên đâu cả.
      </p>
    </section>
  );
};

export default VoiceCompare;
