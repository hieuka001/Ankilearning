import { useCallback, useEffect, useRef } from 'react';
import { useSettings } from '../contexts/SettingsContext';
import { resolveAmbientTrack } from '../lib/ambientTracks';

const clampVolume = (volume: number) => Math.min(Math.max(volume, 0), 1);
const getTargetVolume = (volume: number) => clampVolume(volume) * 0.42;

export default function BackgroundMusic() {
  const { settings } = useSettings();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // Id của interval fade-out đang chạy (nếu có). Lỗi cũ: stopAmbient tạo
  // interval mà không lưu id — tắt rồi bật lại nhanh để interval cũ chạy
  // tiếp, kéo volume về 0 và pause audio ngay cả khi nhạc đang phải phát.
  const fadeIntervalRef = useRef<number | null>(null);
  const shouldPlayRef = useRef(false);
  const loadedTrackIdRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const clearFade = useCallback(() => {
    if (fadeIntervalRef.current !== null) {
      window.clearInterval(fadeIntervalRef.current);
      fadeIntervalRef.current = null;
    }
  }, []);

  const ensureAudio = useCallback(() => {
    if (audioRef.current) return audioRef.current;

    const audio = new Audio(resolveAmbientTrack(settingsRef.current.backgroundMusicTrack).src);
    audio.loop = true;
    // Only download the music file when the user actually turns music on.
    audio.preload = 'none';
    audio.volume = 0;
    loadedTrackIdRef.current = resolveAmbientTrack(settingsRef.current.backgroundMusicTrack).id;
    audioRef.current = audio;

    return audio;
  }, []);

  const stopAmbient = useCallback(() => {
    shouldPlayRef.current = false;
    // Hủy fade cũ trước khi tạo fade mới — không thì 2 interval cùng kéo volume.
    clearFade();

    const audio = audioRef.current;
    if (!audio || audio.paused) return;

    // iOS Safari KHÔNG cho chỉnh audio.volume bằng code (gán vào bị bỏ qua,
    // volume luôn = 1) nên fade cũ chờ volume về 0 thì không bao giờ tới
    // ngưỡng pause — nhạc cứ phát dù đã tắt (báo lỗi 2027-01-01). Đếm bước
    // theo thời gian rồi pause dứt khoát sau ~0,32s bất kể volume đọc được.
    let steps = 0;
    fadeIntervalRef.current = window.setInterval(() => {
      steps += 1;
      audio.volume = Math.max(0, audio.volume - 0.055);
      if (steps >= 8 || audio.volume <= 0.01) {
        clearFade();
        if (!shouldPlayRef.current) {
          audio.pause();
          audio.currentTime = 0;
          audio.volume = 0;
        }
      }
    }, 40);
  }, [clearFade]);

  const startAmbient = useCallback(async (volumeOverride?: number) => {
    shouldPlayRef.current = true;
    // Hủy fade-out đang chạy (nếu có) trước khi phát lại — nếu không
    // interval cũ sẽ pause audio ngay sau khi bật.
    clearFade();

    const audio = ensureAudio();
    const targetVolume = getTargetVolume(volumeOverride ?? settingsRef.current.volume);
    audio.volume = targetVolume;

    try {
      await audio.play();
    } catch {
      // Browsers only allow music after a real user gesture. The interaction
      // listeners below will call startAmbient again when the user taps or types.
    }
  }, [clearFade, ensureAudio]);

  // ĐƯỜNG ĐIỀU KHIỂN DUY NHẤT: settings.backgroundMusic là source of truth.
  // Trước đây Settings vừa updateSettings vừa dispatch event điều khiển nên
  // start/stop chạy 2 lần cho mỗi lần bật/tắt.
  useEffect(() => {
    if (!settings.backgroundMusic) {
      stopAmbient();
      return undefined;
    }

    const handleInteraction = () => {
      const audio = audioRef.current;
      // Chỉ phát lại khi nhạc đang phải phát mà audio lại đang dừng (VD
      // play() bị chặn bởi autoplay policy) — không gọi play() vô tội vạ
      // trên mỗi lần chạm khi nhạc đang phát bình thường.
      if (audio && audio.paused && shouldPlayRef.current) {
        startAmbient().catch(() => undefined);
      }
    };

    window.addEventListener('pointerdown', handleInteraction, { passive: true });
    window.addEventListener('keydown', handleInteraction);
    startAmbient().catch(() => undefined);

    return () => {
      window.removeEventListener('pointerdown', handleInteraction);
      window.removeEventListener('keydown', handleInteraction);
    };
  }, [settings.backgroundMusic, startAmbient, stopAmbient]);

  // Đổi bản nhạc: đổi src; đang phát thì phát tiếp bản mới, đang tắt thì
  // chỉ đổi src để lần bật sau dùng bản mới.
  useEffect(() => {
    const track = resolveAmbientTrack(settings.backgroundMusicTrack);
    const audio = audioRef.current;
    if (!audio || loadedTrackIdRef.current === track.id) return;
    loadedTrackIdRef.current = track.id;
    const wasPlaying = shouldPlayRef.current && !audio.paused;
    audio.src = track.src;
    audio.load();
    if (wasPlaying) {
      audio.volume = getTargetVolume(settingsRef.current.volume);
      audio.play().catch(() => undefined);
    }
  }, [settings.backgroundMusicTrack]);

  useEffect(() => {
    const audio = audioRef.current;
    // Không động vào volume khi fade-out đang chạy — effect này mà set
    // volume 0 giữa chừng thì fade bị cắt ngang sai trạng thái.
    if (!audio || fadeIntervalRef.current !== null) return;

    audio.volume = shouldPlayRef.current ? getTargetVolume(settings.volume) : 0;
  }, [settings.volume]);

  useEffect(() => {
    return () => {
      clearFade();
      const audio = audioRef.current;
      if (!audio) return;
      audio.pause();
      audioRef.current = null;
    };
  }, [clearFade]);

  return null;
}
