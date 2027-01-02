import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { updateProfile, type User } from 'firebase/auth';
import { collection, doc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';
import { motion } from 'motion/react';
import {
  BadgeCheck,
  Bell,
  Camera,
  Clock,
  ExternalLink,
  Flame,
  Key,
  Languages,
  Loader2,
  LogOut,
  Mail,
  Moon,
  Music,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Trophy,
  Trash2,
  Upload,
  User as UserIcon,
  Volume2
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { db } from '../firebase';
import { useSettings } from '../contexts/SettingsContext';
import { AMBIENT_TRACKS, resolveAmbientTrack } from '../lib/ambientTracks';
import { TTS_VOICE_OPTIONS, speakText, type TtsVoiceId } from '../lib/tts';
import { playSound } from '../lib/sounds';
import { UserProfile } from '../types';
import { toast } from 'sonner';
import {
  DEFAULT_FSRS_WEIGHTS,
  DEFAULT_SCHEDULER_CONFIG,
  normalizeSchedulerConfig,
  parseSchedulerSteps,
  serializeSchedulerSteps,
  type SchedulerConfigInput,
} from '../lib/spacedRepetition';
import { fetchDeckCardsCached, getDeckCacheSignature } from '../lib/deckAnalytics';
import {
  buildReviewSequences,
  buildSequencesFromRevlog,
  revlogStats,
  countPredictionSamples,
  countReviews,
  MIN_OPTIMIZATION_SAMPLES,
  optimizeWeights,
  type OptimizeWeightsResult,
  type ReviewSequence,
} from '../lib/fsrsOptimizer';
import { normalizeLanguage, SUPPORTED_LANGUAGES } from '../lib/language';

interface SettingsProps {
  user: User | null;
  profile: UserProfile | null;
  onLogout?: () => Promise<void>;
}

interface SettingRowProps {
  icon: ReactNode;
  title: string;
  description: string;
  action: ReactNode;
}

const AVATAR_CANVAS_SIZE = 320;
const MAX_STATIC_AVATAR_DATA_URL_LENGTH = 420_000;
const MAX_GIF_AVATAR_FILE_SIZE = 640 * 1024;
const MAX_AVATAR_DATA_URL_LENGTH = 900_000;
const SUPPORTED_AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không thể đọc file ảnh.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Không thể xử lý ảnh này.'));
    image.src = src;
  });
}

async function fileToAvatarDataUrl(file: File): Promise<string> {
  if (!SUPPORTED_AVATAR_TYPES.includes(file.type)) {
    throw new Error('Chỉ hỗ trợ PNG, JPG, WEBP hoặc GIF.');
  }

  if (file.type === 'image/gif') {
    if (file.size > MAX_GIF_AVATAR_FILE_SIZE) {
      throw new Error('GIF upload cần dưới 640KB để lưu trực tiếp. Với GIF lớn hơn, hãy dùng link ảnh.');
    }

    const gifDataUrl = await readFileAsDataUrl(file);
    if (gifDataUrl.length > MAX_AVATAR_DATA_URL_LENGTH) {
      throw new Error('GIF quá lớn để lưu trực tiếp. Hãy dùng link ảnh.');
    }
    return gifDataUrl;
  }

  const originalDataUrl = await readFileAsDataUrl(file);
  const image = await loadImage(originalDataUrl);
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
  }

  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const cropSize = Math.min(sourceWidth, sourceHeight);
  const sourceX = Math.max(0, (sourceWidth - cropSize) / 2);
  const sourceY = Math.max(0, (sourceHeight - cropSize) / 2);

  canvas.width = AVATAR_CANVAS_SIZE;
  canvas.height = AVATAR_CANVAS_SIZE;
  context.imageSmoothingQuality = 'high';
  context.drawImage(
    image,
    sourceX,
    sourceY,
    cropSize,
    cropSize,
    0,
    0,
    AVATAR_CANVAS_SIZE,
    AVATAR_CANVAS_SIZE
  );

  let output = canvas.toDataURL('image/webp', 0.82);
  if (output.length > MAX_STATIC_AVATAR_DATA_URL_LENGTH) {
    output = canvas.toDataURL('image/webp', 0.68);
  }

  if (output.length > MAX_STATIC_AVATAR_DATA_URL_LENGTH) {
    throw new Error('Ảnh quá lớn để lưu trực tiếp. Hãy chọn ảnh nhẹ hơn hoặc dùng link ảnh.');
  }

  return output;
}

function SettingRow({ icon, title, description, action }: SettingRowProps) {
  return (
    <div className="flex flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-4">
        <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-900 shadow-sm dark:border-white/10 dark:bg-white/5 dark:text-white">
          {icon}
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-zinc-950 dark:text-white">{title}</p>
          <p className="mt-1 max-w-xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">{description}</p>
        </div>
      </div>
      <div className="shrink-0 sm:pl-6">{action}</div>
    </div>
  );
}

export default function Settings({ user, profile, onLogout }: SettingsProps) {
  const { settings, updateSettings } = useSettings();
  const [geminiApiKey, setGeminiApiKey] = useState(profile?.settings?.geminiApiKey || profile?.settings?.aiApiKey || '');
  const [sharedAiConfigured, setSharedAiConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    import('../services/aiService')
      .then(({ getSharedAiStatus }) => getSharedAiStatus())
      .then((status) => {
        if (!cancelled) setSharedAiConfigured(status.configured);
      })
      .catch(() => {
        if (!cancelled) setSharedAiConfigured(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingReminder, setIsSavingReminder] = useState(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileName, setProfileName] = useState(profile?.displayName || user?.displayName || '');
  const [avatarUrl, setAvatarUrl] = useState(profile?.photoURL || user?.photoURL || '');
  const avatarFileInputRef = useRef<HTMLInputElement>(null);
  const reminderSettings = profile?.settings?.studyReminder || settings.studyReminder || {
    enabled: false,
    time: '21:00',
    timezone: 'Asia/Bangkok',
  };
  const [reminderDraft, setReminderDraft] = useState({
    enabled: reminderSettings.enabled,
    time: reminderSettings.time || '21:00',
    timezone: reminderSettings.timezone || 'Asia/Bangkok',
  });
  const schedulerConfig = useMemo(() => normalizeSchedulerConfig(profile?.settings?.scheduler || settings.scheduler), [profile?.settings?.scheduler, settings.scheduler]);
  const [schedulerDraft, setSchedulerDraft] = useState({
    learningSteps: serializeSchedulerSteps(schedulerConfig.learningSteps),
    relearningSteps: serializeSchedulerSteps(schedulerConfig.relearningSteps),
    desiredRetentionPercent: String(Math.round(schedulerConfig.desiredRetention * 100)),
    newCardsPerDay: String(schedulerConfig.newCardsPerDay),
    reviewsPerDay: String(schedulerConfig.reviewsPerDay),
    maximumInterval: String(schedulerConfig.maximumInterval),
    leechThreshold: String(schedulerConfig.leechThreshold),
    intervalModifier: String(schedulerConfig.intervalModifier),
    burySiblings: schedulerConfig.burySiblings,
  });
  // Bản nháp tương ứng với cấu hình ĐÃ lưu — so sánh với schedulerDraft để
  // hiện chỉ báo "có thay đổi chưa lưu" cho mục thuật toán (lưu thủ công).
  const savedSchedulerDraft = useMemo(() => ({
    learningSteps: serializeSchedulerSteps(schedulerConfig.learningSteps),
    relearningSteps: serializeSchedulerSteps(schedulerConfig.relearningSteps),
    desiredRetentionPercent: String(Math.round(schedulerConfig.desiredRetention * 100)),
    newCardsPerDay: String(schedulerConfig.newCardsPerDay),
    reviewsPerDay: String(schedulerConfig.reviewsPerDay),
    maximumInterval: String(schedulerConfig.maximumInterval),
    leechThreshold: String(schedulerConfig.leechThreshold),
    intervalModifier: String(schedulerConfig.intervalModifier),
    burySiblings: schedulerConfig.burySiblings,
  }), [schedulerConfig]);
  const schedulerDirty = JSON.stringify(schedulerDraft) !== JSON.stringify(savedSchedulerDraft);

  // --- Tối ưu tham số FSRS cá nhân (đợt 4) ---------------------------------
  // Dữ liệu ôn chỉ tải khi user bấm "Kiểm tra dữ liệu ôn" — không tải sẵn.
  // Bộ trọng số tối ưu được gắn vào một "override" chờ lưu cùng nút
  // "Lưu cấu hình" của mục thuật toán (đúng luồng draft/lưu hiện hữu).
  const [fsrsData, setFsrsData] = useState<{ reviews: number; samples: number; retention?: number | null; perDay?: number } | null>(null);
  const [isLoadingFsrsData, setIsLoadingFsrsData] = useState(false);
  const fsrsSequencesRef = useRef<ReviewSequence[] | null>(null);
  const [isOptimizingFsrs, setIsOptimizingFsrs] = useState(false);
  const fsrsCancelRef = useRef(false);
  const [fsrsOptimizeResult, setFsrsOptimizeResult] = useState<
    Extract<OptimizeWeightsResult, { status: 'ok' }> | null
  >(null);
  const [fsrsWeightsOverride, setFsrsWeightsOverride] = useState<
    | { weights: number[] | null; optimizedAt?: string; samples?: number }
    | undefined
  >(undefined);
  const fsrsDirty = fsrsWeightsOverride !== undefined;
  const [dailyGoalDraft, setDailyGoalDraft] = useState(String(profile?.settings?.dailyGoal || 20));
  const [isSavingDailyGoal, setIsSavingDailyGoal] = useState(false);

  useEffect(() => {
    setGeminiApiKey(profile?.settings?.geminiApiKey || profile?.settings?.aiApiKey || '');
  }, [profile?.settings?.geminiApiKey, profile?.settings?.aiApiKey]);

  useEffect(() => {
    setDailyGoalDraft(String(profile?.settings?.dailyGoal || 20));
  }, [profile?.settings?.dailyGoal]);

  useEffect(() => {
    setProfileName(profile?.displayName || user?.displayName || '');
    setAvatarUrl(profile?.photoURL || user?.photoURL || '');
  }, [profile?.displayName, profile?.photoURL, user?.displayName, user?.photoURL]);

  useEffect(() => {
    setReminderDraft({
      enabled: reminderSettings.enabled,
      time: reminderSettings.time || '21:00',
      timezone: reminderSettings.timezone || 'Asia/Bangkok',
    });
  }, [reminderSettings.enabled, reminderSettings.time, reminderSettings.timezone]);

  useEffect(() => {
    setSchedulerDraft({
      learningSteps: serializeSchedulerSteps(schedulerConfig.learningSteps),
      relearningSteps: serializeSchedulerSteps(schedulerConfig.relearningSteps),
      desiredRetentionPercent: String(Math.round(schedulerConfig.desiredRetention * 100)),
      newCardsPerDay: String(schedulerConfig.newCardsPerDay),
      reviewsPerDay: String(schedulerConfig.reviewsPerDay),
      maximumInterval: String(schedulerConfig.maximumInterval),
      leechThreshold: String(schedulerConfig.leechThreshold),
      intervalModifier: String(schedulerConfig.intervalModifier),
      burySiblings: schedulerConfig.burySiblings,
    });
  }, [schedulerConfig]);

  const volumePercent = useMemo(() => Math.round((settings.volume ?? 0.5) * 100), [settings.volume]);
  const savedDisplayName = profile?.displayName || user?.displayName || 'Người dùng';
  const savedPhotoURL = profile?.photoURL || user?.photoURL || '';
  const avatarPreview = avatarUrl.trim() || savedPhotoURL;
  const googleAvatar = user?.providerData.find((provider) => provider.photoURL)?.photoURL || user?.photoURL || '';
  const profileInitial = (savedDisplayName.trim()[0] || 'U').toUpperCase();
  const isLocalAvatarDraft = /^data:image\//i.test(avatarUrl.trim());
  const isGifAvatar = /^data:image\/gif/i.test(avatarPreview) || /\.gif(?:[?#].*)?$/i.test(avatarPreview);
  const currentLanguage = normalizeLanguage(profile?.settings?.language || settings.language);

  const handleBackgroundMusicChange = (enabled: boolean) => {
    // Một đường điều khiển duy nhất: BackgroundMusic theo dõi
    // settings.backgroundMusic. Trước đây hàm này vừa updateSettings vừa
    // dispatch event điều khiển nên start/stop chạy 2 lần mỗi lần bật/tắt.
    updateSettings({ backgroundMusic: enabled });
  };

  const handleAvatarFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';

    if (!file) return;

    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      setAvatarUrl(dataUrl);
      toast.success(file.type === 'image/gif' ? 'Đã chọn GIF động từ máy.' : 'Đã chọn ảnh từ máy.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể dùng file ảnh này.';
      toast.error(message);
    }
  };

  const handleLanguageChange = async (value: string) => {
    const nextLanguage = normalizeLanguage(value);
    updateSettings({ language: nextLanguage });

    if (!user) return;

    try {
      await updateDoc(doc(db, 'users', user.uid), {
        'settings.language': nextLanguage,
      });
      toast.success('Đã cập nhật ngôn ngữ học tập.');
    } catch {
      toast.error('Không thể lưu ngôn ngữ học tập.');
    }
  };

  const handleSaveProfile = async () => {
    if (!user) return;

    const nextDisplayName = profileName.trim();
    const nextPhotoURL = avatarUrl.trim();

    if (!nextDisplayName) {
      toast.error('Tên hiển thị không được để trống.');
      return;
    }

    if (nextDisplayName.length > 80) {
      toast.error('Tên hiển thị nên dưới 80 ký tự.');
      return;
    }

    const isUploadedAvatar = /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(nextPhotoURL);

    if (isUploadedAvatar && nextPhotoURL.length > MAX_AVATAR_DATA_URL_LENGTH) {
      toast.error('Avatar từ máy quá lớn để lưu. Hãy dùng link ảnh.');
      return;
    }

    if (nextPhotoURL && !/^https?:\/\//i.test(nextPhotoURL) && !isUploadedAvatar) {
      toast.error('Avatar cần là link ảnh http/https hoặc file ảnh upload từ máy.');
      return;
    }

    setIsSavingProfile(true);
    try {
      await updateProfile(user, {
        displayName: nextDisplayName,
        photoURL: isUploadedAvatar ? (user.photoURL || null) : (nextPhotoURL || null),
      });

      await updateDoc(doc(db, 'users', user.uid), {
        displayName: nextDisplayName,
        photoURL: nextPhotoURL,
        updatedAt: new Date().toISOString(),
      });

      // setDoc + merge (not updateDoc): the leaderboard entry may not exist
      // yet, and the rules allow creating it.
      setDoc(doc(db, 'leaderboards', 'global', 'users', user.uid), {
        username: nextDisplayName,
        avatar: nextPhotoURL,
      }, { merge: true }).catch((error) => console.warn('Không đồng bộ được bảng xếp hạng.', error));

      toast.success('Đã cập nhật tên và avatar.');
    } catch (error) {
      console.error(error);
      toast.error('Không thể cập nhật hồ sơ.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleSaveKeys = async () => {
    if (!user) return;

    setIsSaving(true);
    try {
      const trimmedKey = geminiApiKey.trim();
      await updateDoc(doc(db, 'users', user.uid), {
        'settings.geminiApiKey': trimmedKey,
        'settings.aiApiKey': trimmedKey
      });
      // The key intentionally stays only in the Firestore profile (read back
      // via profile.settings); it is no longer mirrored into local settings.
      toast.success('Đã lưu Gemini API Key.');
    } catch {
      toast.error('Không thể lưu Gemini API Key.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestGemini = async () => {
    const trimmedKey = geminiApiKey.trim();
    if (!trimmedKey) {
      toast.error('Vui lòng nhập Gemini API Key.');
      return;
    }

    setIsSaving(true);
    try {
      const { generateFlashcardsFromText } = await import('../services/aiService');
      await generateFlashcardsFromText('Đau ngực cấp trong y khoa', 1, '', { geminiApiKey: trimmedKey });
      toast.success('Gemini đã kết nối thành công.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể kiểm tra Gemini.';
      toast.error(`Lỗi Gemini: ${message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveDailyGoal = async () => {
    if (!user) return;

    const parsed = Math.round(Number(dailyGoalDraft));
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1000) {
      toast.error('Mục tiêu mỗi ngày cần là số nguyên từ 1 đến 1000.');
      return;
    }

    setIsSavingDailyGoal(true);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        'settings.dailyGoal': parsed,
      });
      toast.success('Đã lưu mục tiêu học mỗi ngày.');
    } catch {
      toast.error('Không thể lưu mục tiêu học mỗi ngày.');
    } finally {
      setIsSavingDailyGoal(false);
    }
  };

  const handleSaveScheduler = async () => {
    try {
      // Start from the current normalized config so fields the new engine no
      // longer exposes (legacy tuning values) are preserved untouched in
      // storage; only the controls shown below are edited.
      const schedulerInput: SchedulerConfigInput = {
        ...schedulerConfig,
        learningSteps: parseSchedulerSteps(schedulerDraft.learningSteps, DEFAULT_SCHEDULER_CONFIG.learningSteps),
        relearningSteps: parseSchedulerSteps(schedulerDraft.relearningSteps, DEFAULT_SCHEDULER_CONFIG.relearningSteps),
        desiredRetention: Number(schedulerDraft.desiredRetentionPercent) / 100,
        newCardsPerDay: Number(schedulerDraft.newCardsPerDay),
        reviewsPerDay: Number(schedulerDraft.reviewsPerDay),
        maximumInterval: Number(schedulerDraft.maximumInterval),
        leechThreshold: Number(schedulerDraft.leechThreshold),
        intervalModifier: Number(schedulerDraft.intervalModifier),
        burySiblings: schedulerDraft.burySiblings,
      };

      // Personalized FSRS weights pending in the optimizer panel below:
      // an array applies the fitted set, `null` resets to the defaults.
      if (fsrsWeightsOverride !== undefined) {
        if (fsrsWeightsOverride.weights === null) {
          delete schedulerInput.fsrsWeights;
          delete schedulerInput.fsrsOptimizedAt;
          delete schedulerInput.fsrsOptimizationSamples;
        } else {
          schedulerInput.fsrsWeights = fsrsWeightsOverride.weights;
          schedulerInput.fsrsOptimizedAt = fsrsWeightsOverride.optimizedAt;
          schedulerInput.fsrsOptimizationSamples = fsrsWeightsOverride.samples;
        }
      }

      const nextScheduler = normalizeSchedulerConfig(schedulerInput);

      updateSettings({ scheduler: nextScheduler });

      if (user) {
        await updateDoc(doc(db, 'users', user.uid), {
          'settings.scheduler': nextScheduler,
        });
      }

      setFsrsWeightsOverride(undefined);
      toast.success('Đã lưu cấu hình thuật toán ôn tập.');
    } catch {
      toast.error('Không thể lưu cấu hình thuật toán ôn tập.');
    }
  };

  const handleCheckFsrsData = async () => {
    if (!user) {
      toast.error('Cần đăng nhập để đọc lịch sử ôn tập.');
      return;
    }

    setIsLoadingFsrsData(true);
    try {
      const sources: Array<{ id?: string; reviewHistory?: unknown }> = [];

      const decksSnap = await getDocs(
        query(collection(db, 'decks'), where('ownerId', '==', user.uid)),
      );
      await Promise.all(
        decksSnap.docs.map(async (deckDoc) => {
          const deckData = deckDoc.data() as {
            updatedAt?: string;
            createdAt?: string;
            cardCount?: number;
          };
          const cards = await fetchDeckCardsCached(
            deckDoc.id,
            getDeckCacheSignature(deckData),
          );
          sources.push(...cards);
        }),
      );

      // Reviews of other people's decks are stored as cardProgress docs
      // carrying the same reviewHistory payload — they are the user's own
      // memory data too, so they count toward the fit.
      const progressSnap = await getDocs(collection(db, `users/${user.uid}/cardProgress`));
      progressSnap.docs.forEach((progressDoc) => {
        sources.push({ id: progressDoc.id, ...(progressDoc.data() as object) });
      });

      // Revlog (append-only, from 2027-01-02) is the primary source;
      // card reviewHistory covers reviews recorded before it existed.
      // Merge per card, preferring the longer sequence to avoid doubles.
      let revlogEntries: Array<Record<string, unknown>> = [];
      try {
        const revlogSnap = await getDocs(collection(db, `users/${user.uid}/revlog`));
        revlogEntries = revlogSnap.docs.map((d) => d.data() as Record<string, unknown>);
      } catch { /* revlog chưa có -> dùng reviewHistory như cũ */ }
      const fromRevlog = buildSequencesFromRevlog(revlogEntries);
      const fromHistory = buildReviewSequences(sources);
      const merged = new Map<string, typeof fromRevlog[number]>();
      [...fromHistory, ...fromRevlog].forEach((seq) => {
        const key = seq.cardId || Math.random().toString(36);
        const prev = merged.get(key);
        if (!prev || seq.reviews.length > prev.reviews.length) merged.set(key, seq);
      });
      const sequences = Array.from(merged.values());
      fsrsSequencesRef.current = sequences;
      const stats = revlogStats(revlogEntries);
      setFsrsData({
        reviews: countReviews(sequences),
        samples: countPredictionSamples(sequences),
        retention: stats.retention,
        perDay: stats.perDay,
      });
      setFsrsOptimizeResult(null);
    } catch {
      toast.error('Không thể đọc lịch sử ôn tập.');
    } finally {
      setIsLoadingFsrsData(false);
    }
  };

  const handleOptimizeFsrs = async () => {
    const sequences = fsrsSequencesRef.current;
    if (!sequences) {
      toast.error('Hãy bấm "Kiểm tra dữ liệu ôn" trước.');
      return;
    }

    fsrsCancelRef.current = false;
    setIsOptimizingFsrs(true);
    try {
      const result = await optimizeWeights(
        sequences,
        schedulerConfig.fsrsWeights ?? [...DEFAULT_FSRS_WEIGHTS],
        {
          config: schedulerConfig,
          // Nhường luồng UI giữa các vòng hạ gradient để trang không đơ.
          yieldBetweenRounds: () => new Promise((resolve) => setTimeout(resolve, 0)),
          isCancelled: () => fsrsCancelRef.current,
        },
      );

      if (result.status === 'ok') {
        setFsrsOptimizeResult(result);
      } else if (result.status === 'insufficient-data') {
        toast.error(
          `Chưa đủ dữ liệu ôn: cần tối thiểu ${MIN_OPTIMIZATION_SAMPLES} mẫu dự đoán, hiện có ${result.samples}. Hãy ôn thêm rồi thử lại.`,
        );
      }
      // 'cancelled': user chủ động dừng — không cần thông báo.
    } catch {
      toast.error('Không thể tối ưu tham số lúc này.');
    } finally {
      setIsOptimizingFsrs(false);
    }
  };

  const handleApplyFsrsWeights = () => {
    if (!fsrsOptimizeResult) return;
    setFsrsWeightsOverride({
      weights: fsrsOptimizeResult.weights,
      optimizedAt: new Date().toISOString(),
      samples: fsrsOptimizeResult.samples,
    });
    toast.success('Đã gắn bộ tham số tối ưu vào bản nháp — bấm "Lưu cấu hình" để áp dụng.');
  };

  const handleResetFsrsWeights = () => {
    setFsrsWeightsOverride({ weights: null });
    setFsrsOptimizeResult(null);
    toast.success('Sẽ trở về tham số FSRS mặc định khi bạn bấm "Lưu cấu hình".');
  };

  const [isMigratingMedia, setIsMigratingMedia] = useState(false);
  const handleMigrateMedia = async () => {
    if (!user || isMigratingMedia) return;
    setIsMigratingMedia(true);
    const toastId = toast.loading('Đang chuyển media sang kho theo hash...');
    try {
      const { externalizeEmbeddedMedia, storeMediaByHash } = await import('../lib/mediaStore');
      const decksSnap = await getDocs(query(collection(db, 'decks'), where('ownerId', '==', user.uid)));
      let scanned = 0;
      let changed = 0;
      let blobs = 0;
      for (const deckDoc of decksSnap.docs) {
        const cardsSnap = await getDocs(collection(db, 'decks', deckDoc.id, 'cards'));
        for (const cardDoc of cardsSnap.docs) {
          scanned += 1;
          const data = cardDoc.data() as Record<string, unknown>;
          if (!JSON.stringify(data).includes('data:image/') && !JSON.stringify(data).includes('data:audio/')) continue;
          const { record, externalized } = await externalizeEmbeddedMedia(
            data,
            (bytes, mime) => storeMediaByHash(user.uid, bytes, mime),
          );
          if (externalized > 0) {
            await updateDoc(doc(db, 'decks', deckDoc.id, 'cards', cardDoc.id), record);
            changed += 1;
            blobs += externalized;
          }
        }
      }
      toast.success(
        changed > 0
          ? `Đã chuyển ${blobs} file media của ${changed} thẻ sang kho theo hash (quét ${scanned} thẻ). Thẻ nhẹ hơn, media trùng chỉ lưu một bản.`
          : `Đã quét ${scanned} thẻ — không còn media nhúng cần chuyển.`,
        { id: toastId, duration: 8000 },
      );
    } catch {
      toast.error('Chưa chuyển được media. Kiểm tra mạng rồi thử lại — thẻ cũ vẫn dùng bình thường.', { id: toastId });
    } finally {
      setIsMigratingMedia(false);
    }
  };

  const handleSaveReminder = async () => {
    if (!user) return;

    const nextReminder = {
      enabled: reminderDraft.enabled,
      time: reminderDraft.time || '21:00',
      timezone: reminderDraft.timezone || 'Asia/Bangkok',
    };

    setIsSavingReminder(true);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        'settings.studyReminder': {
          ...(profile?.settings?.studyReminder || {}),
          ...nextReminder,
        },
      });
      updateSettings({ studyReminder: nextReminder });
      // Inside the desktop/iOS shell, push the updated reminder schedule to
      // the shell right away (it owns the device notifications). No-op in a
      // regular browser/PWA, and never blocks the save feedback.
      import('../lib/shellReminders')
        .then(({ syncShellReminders }) => syncShellReminders(null, nextReminder, { force: true }))
        .catch(() => {});
      setReminderDraft((draft) => ({ ...draft, enabled: nextReminder.enabled }));
      toast.success(nextReminder.enabled ? `Đã bật thông báo học lúc ${nextReminder.time}.` : 'Đã tắt thông báo học.');
    } catch {
      toast.error('Không thể lưu cài đặt nhắc học.');
    } finally {
      setIsSavingReminder(false);
    }
  };

  return (
    <motion.div
      className="mx-auto w-full max-w-6xl space-y-8 pt-2"
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
    >
      <header className="flex flex-col gap-5 border-b border-zinc-200/70 pb-7 dark:border-white/10 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="mb-4 inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-600 shadow-sm dark:border-white/10 dark:bg-white/5 dark:text-zinc-300">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Trải nghiệm cá nhân
          </div>
          <h1 className="text-4xl font-semibold tracking-normal text-zinc-950 dark:text-white md:text-5xl">Cài đặt</h1>
          <p className="mt-3 max-w-2xl text-base leading-7 text-zinc-500 dark:text-zinc-400">
            Quản lý tài khoản, Gemini và các tín hiệu âm thanh để phiên học tập tập trung hơn.
          </p>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 shadow-sm dark:border-white/10 dark:bg-white/5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-950 text-white dark:bg-white dark:text-zinc-950">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-semibold text-zinc-950 dark:text-white">Gemini 3.8 Flash</p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">AI đang dùng trong toàn bộ app</p>
          </div>
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[0.95fr_1.05fr]">
        <section className="premium-panel p-6 dark:bg-zinc-950/70">
          <div className="flex items-start justify-between gap-5">
            <div>
              <p className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Hồ sơ</p>
              <h2 className="mt-2 text-2xl font-semibold text-zinc-950 dark:text-white">Tài khoản học tập</h2>
            </div>
            <BadgeCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
          </div>

          <div className="mt-7 flex items-center gap-4">
            {savedPhotoURL ? (
              <img
                src={savedPhotoURL}
                alt=""
                referrerPolicy="no-referrer"
                className="h-16 w-16 rounded-lg border border-zinc-200 bg-zinc-100 object-cover shadow-sm dark:border-white/10 dark:bg-white/10"
              />
            ) : (
              <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-100 text-xl font-semibold text-zinc-500 shadow-sm dark:border-white/10 dark:bg-white/10 dark:text-zinc-300">
                {profileInitial}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xl font-semibold text-zinc-950 dark:text-white">{savedDisplayName}</p>
              <p className="truncate text-sm text-zinc-500 dark:text-zinc-400">{profile?.email || user?.email}</p>
            </div>
          </div>

          {onLogout && (
            <Button
              type="button"
              variant="outline"
              onClick={() => { void onLogout(); }}
              className="mt-5 h-11 w-full border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10"
            >
              <LogOut className="h-4 w-4" />
              Đăng xuất
            </Button>
          )}

          <div className="mt-6 rounded-lg border border-zinc-200 bg-zinc-50/80 p-4 dark:border-white/10 dark:bg-white/[0.04]">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
              <div className="relative shrink-0">
                {avatarPreview ? (
                  <img
                    src={avatarPreview}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-20 w-20 rounded-lg border border-zinc-200 bg-white object-cover shadow-sm dark:border-white/10 dark:bg-white/10"
                  />
                ) : (
                  <div className="flex h-20 w-20 items-center justify-center rounded-lg border border-zinc-200 bg-white text-2xl font-semibold text-zinc-500 shadow-sm dark:border-white/10 dark:bg-white/10 dark:text-zinc-300">
                    {profileInitial}
                  </div>
                )}
                <div className="absolute -bottom-2 -right-2 flex h-8 min-w-8 items-center justify-center rounded-lg border border-white bg-zinc-950 px-2 text-white shadow-sm dark:border-zinc-900">
                  {isGifAvatar ? <span className="text-[10px] font-bold">GIF</span> : <Camera className="h-4 w-4" />}
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-3">
                <div>
                  <label className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Tên hiển thị</label>
                  <Input
                    value={profileName}
                    onChange={(event) => setProfileName(event.target.value)}
                    className="mt-2 h-11"
                    placeholder="Nhập tên muốn hiển thị"
                    maxLength={80}
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Avatar</label>
                  <Input
                    value={isLocalAvatarDraft ? 'Ảnh/GIF từ máy đã chọn' : avatarUrl}
                    onChange={(event) => setAvatarUrl(event.target.value)}
                    className="mt-2 h-11 font-mono text-xs"
                    placeholder="Dán link https://... hoặc tải file bên dưới"
                    readOnly={isLocalAvatarDraft}
                  />
                  <p className="mt-2 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
                    Hỗ trợ PNG, JPG, WEBP, GIF từ máy hoặc link ảnh trực tiếp. GIF upload giữ nguyên chuyển động nếu file dưới 640KB.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={avatarFileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={handleAvatarFileChange}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => avatarFileInputRef.current?.click()}
                    disabled={isSavingProfile}
                    className="h-9 px-3"
                  >
                    <Upload className="h-4 w-4" />
                    Tải ảnh/GIF
                  </Button>
                  <Button type="button" onClick={handleSaveProfile} disabled={isSavingProfile} className="h-9 px-4">
                    {isSavingProfile ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    Lưu hồ sơ
                  </Button>
                  {googleAvatar ? (
                    <Button type="button" variant="outline" onClick={() => setAvatarUrl(googleAvatar)} disabled={isSavingProfile} className="h-9 px-3">
                      <RefreshCw className="h-4 w-4" />
                      Ảnh Google
                    </Button>
                  ) : null}
                  <Button type="button" variant="ghost" onClick={() => setAvatarUrl('')} disabled={isSavingProfile} className="h-9 px-3">
                    <Trash2 className="h-4 w-4" />
                    Xóa ảnh
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-8 divide-y divide-zinc-200/70 border-y border-zinc-200/70 dark:divide-white/10 dark:border-white/10">
            <SettingRow
              icon={<UserIcon className="h-4 w-4" />}
              title="Tên hiển thị"
              description={savedDisplayName}
              action={<span className="text-sm font-medium text-primary">Có thể chỉnh sửa</span>}
            />
            <SettingRow
              icon={<Mail className="h-4 w-4" />}
              title="Email"
              description={profile?.email || user?.email || 'Chưa có email'}
              action={<ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
            />
          </div>

          <div className="mt-6 grid grid-cols-2 gap-3">
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/5">
              <Flame className="mb-4 h-4 w-4 text-amber-600 dark:text-amber-400" />
              <p className="font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-white">{profile?.streakDays ?? profile?.streak ?? 0}</p>
              <p className="mt-1 text-xs font-medium text-zinc-500">Ngày liên tục</p>
            </div>
            <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/5">
              <Trophy className="mb-4 h-4 w-4 text-primary" />
              <p className="font-mono text-2xl font-semibold tabular-nums text-zinc-950 dark:text-white">{profile?.totalCardsLearned || 0}</p>
              <p className="mt-1 text-xs font-medium text-zinc-500">Thẻ đã học</p>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-4 rounded-lg border border-zinc-200 bg-zinc-50/80 p-4 dark:border-white/10 dark:bg-white/[0.04] sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-950 dark:text-white">Mục tiêu học mỗi ngày</p>
              <p className="mt-1 text-sm leading-6 text-zinc-500 dark:text-zinc-400">
                Số thẻ mục tiêu hiển thị ở thanh tiến độ "Hôm nay" trên Tổng quan và thanh bên.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Input
                type="number"
                min="1"
                max="1000"
                step="1"
                value={dailyGoalDraft}
                onChange={(event) => setDailyGoalDraft(event.target.value)}
                className="h-10 w-24 text-center font-mono"
                aria-label="Mục tiêu số thẻ mỗi ngày"
              />
              <span className="text-sm font-medium text-zinc-500">thẻ/ngày</span>
              <Button type="button" onClick={handleSaveDailyGoal} disabled={isSavingDailyGoal} className="h-10 px-4">
                {isSavingDailyGoal ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Lưu
              </Button>
            </div>
          </div>
        </section>

        <section className="premium-panel p-6 dark:bg-zinc-950/70">
          <div className="flex items-start justify-between gap-5">
            <div>
              <p className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Giao diện & âm thanh</p>
              <h2 className="mt-2 text-2xl font-semibold text-zinc-950 dark:text-white">Cảm giác sử dụng</h2>
            </div>
            <Volume2 className="h-5 w-5 text-primary" />
          </div>

          <div className="mt-5 divide-y divide-zinc-200/70 dark:divide-white/10">
            <SettingRow
              icon={settings.darkMode ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
              title="Giao diện sáng / tối"
              description="Chọn thủ công hoặc để app tự theo giao diện hệ điều hành của thiết bị."
              action={
                <select
                  value={settings.theme}
                  onChange={(event) => updateSettings({ theme: event.target.value as 'light' | 'dark' | 'system' })}
                  className="h-10 min-w-40 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-900 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-white/10 dark:bg-white/5 dark:text-white"
                  aria-label="Chọn giao diện"
                >
                  <option value="light">Sáng</option>
                  <option value="dark">Tối</option>
                  <option value="system">Theo hệ thống</option>
                </select>
              }
            />
            <SettingRow
              icon={<Languages className="h-4 w-4" />}
              title="Ngôn ngữ học tập"
              description="Dùng cho ghi âm, phát âm văn bản và trải nghiệm học."
              action={
                <select
                  value={currentLanguage}
                  onChange={(event) => handleLanguageChange(event.target.value)}
                  className="h-10 min-w-40 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-900 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-white/10 dark:bg-white/5 dark:text-white"
                >
                  {SUPPORTED_LANGUAGES.map((language) => (
                    <option key={language.value} value={language.value}>
                      {language.label}
                    </option>
                  ))}
                </select>
              }
            />
            <SettingRow
              icon={<Volume2 className="h-4 w-4" />}
              title="Âm thanh thao tác"
              description="Earcon ngắn, nhẹ, chỉ dùng để xác nhận thao tác học."
              action={
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon-sm"
                    className="h-8 w-8"
                    onClick={() => playSound('success')}
                    aria-label="Nghe thử âm thanh"
                  >
                    <Play className="h-3.5 w-3.5" />
                  </Button>
                  <Switch checked={settings.soundEffects} onCheckedChange={(val) => updateSettings({ soundEffects: val })} />
                </div>
              }
            />
            <SettingRow
              icon={<Music className="h-4 w-4" />}
              title="Nhạc nền tập trung"
              description="Nhạc đệm êm dịu và ba bản có giai điệu tự sáng tác, phát lặp liền mạch; file chỉ được tải về khi bạn bật tính năng này."
              action={<Switch checked={settings.backgroundMusic} onCheckedChange={handleBackgroundMusicChange} />}
            />
            {settings.backgroundMusic && (
              <div className="py-5">
                <p className="text-sm font-semibold text-zinc-950 dark:text-white">Chọn bản nhạc</p>
                <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Đổi bản nhạc khi đang phát sẽ chuyển ngay sang bản mới.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {AMBIENT_TRACKS.map((track) => {
                    const selected = resolveAmbientTrack(settings.backgroundMusicTrack).id === track.id;
                    return (
                      <button
                        key={track.id}
                        type="button"
                        onClick={() => updateSettings({ backgroundMusicTrack: track.id })}
                        className={`rounded-full px-4 py-2 text-left transition-all ${
                          selected
                            ? 'bg-primary text-white shadow-lg shadow-primary/25'
                            : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10'
                        }`}
                      >
                        <span className="block text-xs font-bold">{track.label}</span>
                        <span className={`block text-[11px] ${selected ? 'text-white/80' : 'text-zinc-400'}`}>{track.description}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <SettingRow
              icon={<Volume2 className="h-4 w-4" />}
              title="Giọng đọc đám mây"
              description="Giọng tự nhiên, phát âm chuẩn khi đọc thẻ; đoạn đã đọc được lưu lại để phát ngay lần sau. Tắt để dùng giọng có sẵn của máy."
              action={<Switch checked={settings.cloudVoice} onCheckedChange={(val) => updateSettings({ cloudVoice: val })} />}
            />
            {settings.cloudVoice && (
              <div className="py-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <p className="text-sm font-semibold text-zinc-950 dark:text-white">Giọng tiếng Anh</p>
                    <div className="mt-2 flex items-center gap-2">
                      <select
                        value={settings.voiceEn}
                        onChange={(event) => updateSettings({ voiceEn: event.target.value as TtsVoiceId })}
                        className="h-10 min-w-40 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-900 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-white/10 dark:bg-white/5 dark:text-white"
                        aria-label="Chọn giọng tiếng Anh"
                      >
                        {TTS_VOICE_OPTIONS.filter((option) => option.lang === 'en').map((option) => (
                          <option key={option.id} value={option.id}>{option.label}</option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-10"
                        onClick={() => speakText('The patient has a fractured radius and needs surgery.', {
                          cloudEnabled: true,
                          voiceEn: settings.voiceEn,
                          voiceVi: settings.voiceVi,
                          rate: settings.speechRate,
                        })}
                      >
                        <Play className="h-3.5 w-3.5" /> Nghe thử
                      </Button>
                    </div>
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-zinc-950 dark:text-white">Giọng tiếng Việt</p>
                    <div className="mt-2 flex items-center gap-2">
                      <select
                        value={settings.voiceVi}
                        onChange={(event) => updateSettings({ voiceVi: event.target.value as TtsVoiceId })}
                        className="h-10 min-w-40 rounded-lg border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-900 outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20 dark:border-white/10 dark:bg-white/5 dark:text-white"
                        aria-label="Chọn giọng tiếng Việt"
                      >
                        {TTS_VOICE_OPTIONS.filter((option) => option.lang === 'vi').map((option) => (
                          <option key={option.id} value={option.id}>{option.label}</option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-10"
                        onClick={() => speakText('Bệnh nhân bị gãy đầu dưới xương quay, cần phẫu thuật kết hợp xương.', {
                          cloudEnabled: true,
                          voiceEn: settings.voiceEn,
                          voiceVi: settings.voiceVi,
                          rate: settings.speechRate,
                        })}
                      >
                        <Play className="h-3.5 w-3.5" /> Nghe thử
                      </Button>
                    </div>
                  </div>
                </div>
                <div className="mt-5">
                  <div className="mb-3 flex items-center justify-between gap-4">
                    <p className="text-sm font-semibold text-zinc-950 dark:text-white">Tốc độ đọc</p>
                    <span className="font-mono text-sm font-semibold text-zinc-950 dark:text-white">{settings.speechRate.toFixed(2)}×</span>
                  </div>
                  <input
                    type="range"
                    min="70"
                    max="130"
                    step="5"
                    value={Math.round(settings.speechRate * 100)}
                    onChange={(event) => updateSettings({ speechRate: Number(event.target.value) / 100 })}
                    className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-zinc-200 accent-primary dark:bg-white/10"
                    aria-label="Tốc độ đọc"
                  />
                </div>
              </div>
            )}
            <div className="py-5">
              <div className="mb-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-zinc-950 dark:text-white">Âm lượng tổng</p>
                  <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Khuyến nghị giữ thấp để không lấn át nội dung học.</p>
                </div>
                <span className="font-mono text-sm font-semibold text-zinc-950 dark:text-white">{volumePercent}%</span>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                value={volumePercent}
                onChange={(event) => updateSettings({ volume: Number(event.target.value) / 100 })}
                className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-zinc-200 accent-primary dark:bg-white/10"
              />
            </div>
          </div>
        </section>
      </div>

      <section className="premium-panel p-6 dark:bg-zinc-950/70">
        <div className="flex flex-col gap-5 border-b border-zinc-200/70 pb-5 dark:border-white/10 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Nhắc học</p>
            <h2 className="mt-2 text-2xl font-semibold text-zinc-950 dark:text-white">Thông báo ôn tập trên web</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">
              App sẽ tạo thông báo trong hộp thông báo mỗi ngày vào khoảng 21:00 nếu bạn bật nhắc học. Khi đăng nhập lại, thông báo chưa xem sẽ tự hiện lên để xác nhận.
            </p>
            <p className="mt-2 max-w-2xl text-sm font-medium leading-6 text-amber-700 dark:text-amber-300">
              Lưu ý: thông báo nhắc học hiện chỉ hoạt động khi app đang mở (chưa có thông báo đẩy khi đóng app).
            </p>
          </div>
          <Button type="button" onClick={handleSaveReminder} disabled={isSavingReminder} className="h-10 px-5">
            {isSavingReminder ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Lưu nhắc học
          </Button>
        </div>

        <div className="mt-5 divide-y divide-zinc-200/70 dark:divide-white/10">
          <SettingRow
            icon={<Bell className="h-4 w-4" />}
            title="Bật thông báo hằng ngày"
            description="Thông báo nằm trong app, có thể đóng sau khi xác nhận và mở lại bằng nút chuông."
            action={
              <Switch
                checked={reminderDraft.enabled}
                onCheckedChange={(value) => setReminderDraft((draft) => ({ ...draft, enabled: value }))}
              />
            }
          />
          <SettingRow
            icon={<Clock className="h-4 w-4" />}
            title="Giờ nhắc"
            description="Lịch nhắc cố định theo giờ Việt Nam để phù hợp thói quen ôn bài buổi tối."
            action={
              <div className="flex items-center gap-2">
                <Input value="21:00" disabled className="h-10 w-28 text-center font-mono" />
                <span className="text-sm font-medium text-zinc-500">GMT+7</span>
              </div>
            }
          />
        </div>
      </section>

      <section className="premium-panel p-6 dark:bg-zinc-950/70">
        <div className="flex flex-col gap-5 border-b border-zinc-200/70 pb-5 dark:border-white/10 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Thuật toán ôn tập</p>
            <h2 className="mt-2 text-2xl font-semibold text-zinc-950 dark:text-white">Thời gian học thẻ</h2>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-zinc-500 dark:text-zinc-400">
              Thuật toán FSRS-6 tính khoảng ôn từ độ ổn định, độ khó và khả năng nhớ lại của từng thẻ. Bước học nhập dạng <span className="font-mono">1m, 10m, 1d</span>.
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-start gap-2 md:items-end">
            <Button type="button" onClick={handleSaveScheduler} className="h-10 px-5">
              <Save className="h-4 w-4" />
              Lưu cấu hình
            </Button>
            {(schedulerDirty || fsrsDirty) && (
              <span className="inline-flex items-center gap-2 rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-700 dark:bg-amber-500/10 dark:text-amber-300">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                Có thay đổi chưa lưu
              </span>
            )}
          </div>
        </div>

        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <div>
            <label className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Bước học (thẻ mới)</label>
            <Input
              value={schedulerDraft.learningSteps}
              onChange={(event) => setSchedulerDraft((draft) => ({ ...draft, learningSteps: event.target.value }))}
              className="mt-2 h-11 font-mono"
              placeholder="1m, 10m, 1d"
            />
          </div>
          <div>
            <label className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Bước học lại (khi quên)</label>
            <Input
              value={schedulerDraft.relearningSteps}
              onChange={(event) => setSchedulerDraft((draft) => ({ ...draft, relearningSteps: event.target.value }))}
              className="mt-2 h-11 font-mono"
              placeholder="10m, 1d"
            />
          </div>
        </div>

        <div className="mt-6 rounded-lg border border-zinc-200 bg-zinc-50/80 p-4 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="mb-3 flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-zinc-950 dark:text-white">Tỷ lệ nhớ mục tiêu (retention)</p>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Càng cao ôn càng dày. Khuyến nghị 85–92% cho học đều mỗi ngày.</p>
            </div>
            <span className="font-mono text-sm font-semibold text-zinc-950 dark:text-white">{schedulerDraft.desiredRetentionPercent}%</span>
          </div>
          <input
            type="range"
            min="70"
            max="98"
            step="1"
            value={schedulerDraft.desiredRetentionPercent}
            onChange={(event) => setSchedulerDraft((draft) => ({ ...draft, desiredRetentionPercent: event.target.value }))}
            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-zinc-200 accent-primary dark:bg-white/10"
            aria-label="Tỷ lệ nhớ mục tiêu"
          />
          <div className="mt-2 flex justify-between text-xs text-zinc-500">
            <span>70%</span>
            <span>98%</span>
          </div>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {([
            ['newCardsPerDay', 'Thẻ mới mỗi ngày', '1'],
            ['reviewsPerDay', 'Lượt ôn tối đa mỗi ngày', '1'],
            ['maximumInterval', 'Khoảng ôn tối đa (ngày)', '1'],
            ['leechThreshold', 'Ngưỡng thẻ khó (số lần quên)', '1'],
            ['intervalModifier', 'Hệ số khoảng ôn', '0.05'],
          ] as const).map(([key, label, step]) => (
            <div key={key}>
              <label className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">{label}</label>
              <Input
                type="number"
                step={step}
                min="0"
                value={schedulerDraft[key]}
                onChange={(event) => setSchedulerDraft((draft) => ({ ...draft, [key]: event.target.value }))}
                className="mt-2 h-11 font-mono"
              />
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
          Thẻ đạt ngưỡng thẻ khó (quên quá số lần trên) sẽ tự tạm dừng để bạn sửa lại nội dung thẻ thay vì ôn tiếp.
        </p>
        <div className="mt-5 flex items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-white/5">
          <div>
            <p className="text-sm font-semibold text-zinc-950 dark:text-white">Ẩn thẻ cùng gốc trong ngày</p>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">Ẩn các thẻ cùng note trong cùng một phiên học để giảm gợi nhớ giả.</p>
          </div>
          <Switch
            checked={schedulerDraft.burySiblings}
            onCheckedChange={(value) => setSchedulerDraft((draft) => ({ ...draft, burySiblings: value }))}
          />
        </div>

        <div className="mt-5 rounded-lg border border-zinc-200 bg-zinc-50/80 p-4 dark:border-white/10 dark:bg-white/[0.04]">
          <p className="text-sm font-semibold text-zinc-950 dark:text-white">Kho media theo hash</p>
          <p className="mt-1 text-sm leading-6 text-zinc-500 dark:text-zinc-400">
            Audio/ảnh lưu một lần theo mã nội dung, thẻ chỉ giữ tham chiếu — hết giới hạn 900KB/thẻ,
            bộ lớn như Destination giữ trọn media gốc. Thẻ nhập mới tự dùng kho này; thẻ cũ bấm nút dưới để chuyển dần.
          </p>
          <Button type="button" variant="outline" className="mt-3" disabled={isMigratingMedia} onClick={handleMigrateMedia}>
            {isMigratingMedia ? 'Đang chuyển...' : 'Chuyển media thẻ cũ sang kho hash'}
          </Button>
        </div>

        <div className="mt-5 rounded-lg border border-zinc-200 bg-zinc-50/80 p-4 dark:border-white/10 dark:bg-white/[0.04]">
          <div className="flex items-start gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold text-zinc-950 dark:text-white">Tối ưu tham số FSRS (cá nhân hoá)</p>
              <p className="mt-1 text-sm leading-6 text-zinc-500 dark:text-zinc-400">
                Giống nút "Optimize" của Anki: app phát lại toàn bộ lịch sử ôn của bạn qua thuật toán FSRS
                và tinh chỉnh 21 trọng số sao cho dự đoán khả năng nhớ khớp nhất với kết quả ôn thật của chính bạn.
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-2 text-sm leading-6">
            {fsrsWeightsOverride?.weights === null ? (
              <p className="font-medium text-amber-700 dark:text-amber-300">
                Sẽ đặt lại tham số FSRS mặc định khi bạn bấm "Lưu cấu hình".
              </p>
            ) : fsrsWeightsOverride?.weights ? (
              <p className="font-medium text-amber-700 dark:text-amber-300">
                Có bộ tham số tối ưu chưa lưu — bấm "Lưu cấu hình" ở đầu mục này để áp dụng.
              </p>
            ) : schedulerConfig.fsrsWeights ? (
              <p className="text-zinc-600 dark:text-zinc-300">
                Đang dùng <span className="font-semibold">tham số cá nhân hoá</span>
                {schedulerConfig.fsrsOptimizedAt
                  ? ` — tối ưu ngày ${new Date(schedulerConfig.fsrsOptimizedAt).toLocaleDateString('vi-VN')}`
                  : ''}
                {schedulerConfig.fsrsOptimizationSamples
                  ? ` trên ${schedulerConfig.fsrsOptimizationSamples.toLocaleString('vi-VN')} mẫu dự đoán`
                  : ''}
                .
              </p>
            ) : (
              <p className="text-zinc-600 dark:text-zinc-300">
                Đang dùng tham số FSRS-6 mặc định (chung cho mọi người dùng).
              </p>
            )}

            {fsrsData && (
              <p className="text-zinc-600 dark:text-zinc-300">
                Lịch sử ôn dùng được: <span className="font-semibold">{fsrsData.reviews.toLocaleString('vi-VN')} lượt ôn</span>
                {' '}· <span className="font-semibold">{fsrsData.samples.toLocaleString('vi-VN')} mẫu dự đoán</span>
                {typeof fsrsData.retention === 'number' && (
                  <> · nhớ thật <span className="font-semibold">{Math.round(fsrsData.retention * 100)}%</span></>
                )}
                {!!fsrsData.perDay && (
                  <> · <span className="font-semibold">{Math.round(fsrsData.perDay)}</span> lượt/ngày</>
                )}
                {fsrsData.samples < MIN_OPTIMIZATION_SAMPLES
                  ? ` — chưa đủ để tối ưu (cần tối thiểu ${MIN_OPTIMIZATION_SAMPLES} mẫu như Anki). Hãy ôn thêm rồi thử lại.`
                  : ' — đủ điều kiện tối ưu.'}
              </p>
            )}

            {fsrsOptimizeResult && (
              <p className="text-zinc-600 dark:text-zinc-300">
                Kết quả tối ưu: log-loss <span className="font-mono font-semibold">{fsrsOptimizeResult.logLossBefore.toFixed(4)}</span>
                {' → '}<span className="font-mono font-semibold">{fsrsOptimizeResult.logLossAfter.toFixed(4)}</span>
                {' '}(càng thấp dự đoán càng khớp trí nhớ của bạn), khớp trên{' '}
                {fsrsOptimizeResult.samples.toLocaleString('vi-VN')} mẫu.
              </p>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="outline"
              onClick={handleCheckFsrsData}
              disabled={isLoadingFsrsData || isOptimizingFsrs}
              className="h-10 px-4"
            >
              {isLoadingFsrsData ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Kiểm tra dữ liệu ôn
            </Button>
            {isOptimizingFsrs ? (
              <>
                <Button type="button" disabled className="h-10 px-4">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Đang tối ưu…
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => { fsrsCancelRef.current = true; }}
                  className="h-10 px-4"
                >
                  Huỷ
                </Button>
              </>
            ) : (
              <Button
                type="button"
                onClick={handleOptimizeFsrs}
                disabled={!fsrsData || fsrsData.samples < MIN_OPTIMIZATION_SAMPLES}
                className="h-10 px-4"
              >
                <Sparkles className="h-4 w-4" />
                Tối ưu hoá từ lịch sử ôn của tôi
              </Button>
            )}
            {fsrsOptimizeResult && !isOptimizingFsrs && (
              <Button type="button" onClick={handleApplyFsrsWeights} className="h-10 px-4">
                <Save className="h-4 w-4" />
                Áp dụng bộ tham số này
              </Button>
            )}
            {(schedulerConfig.fsrsWeights || fsrsWeightsOverride?.weights) && fsrsWeightsOverride?.weights !== null && (
              <Button
                type="button"
                variant="outline"
                onClick={handleResetFsrsWeights}
                disabled={isOptimizingFsrs}
                className="h-10 px-4"
              >
                <RotateCcw className="h-4 w-4" />
                Đặt lại tham số mặc định
              </Button>
            )}
          </div>
          <p className="mt-3 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
            Tối ưu chạy ngay trên trình duyệt (vài giây với khoảng 5.000 lượt ôn, tối đa 20.000 lượt ôn gần nhất).
            Áp dụng xong cần bấm "Lưu cấu hình" như mọi thay đổi khác của mục thuật toán.
          </p>
        </div>
      </section>

      <section className="premium-panel overflow-hidden dark:bg-zinc-950/70">
        <div className="grid lg:grid-cols-[0.82fr_1.18fr]">
          <div className="border-b border-zinc-200/70 p-6 dark:border-white/10 lg:border-b-0 lg:border-r">
            <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-zinc-950 text-white shadow-sm dark:bg-white dark:text-zinc-950">
              <Key className="h-5 w-5" />
            </div>
            <p className="mt-6 text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">Công cụ AI</p>
            <h2 className="mt-2 text-2xl font-semibold text-zinc-950 dark:text-white">Gemini API</h2>
            <p className="mt-3 max-w-md text-sm leading-6 text-zinc-500 dark:text-zinc-400">
              {sharedAiConfigured
                ? 'AI dùng chung đã sẵn sàng: bạn dùng ngay không cần key, tối đa 60 lượt mỗi ngày.'
                : sharedAiConfigured === false
                  ? 'AI dùng chung chưa sẵn sàng, app đang dùng key cá nhân của bạn.'
                  : 'Đang kiểm tra AI dùng chung…'}
            </p>
            <p className="mt-3 max-w-md text-sm leading-6 text-zinc-600 dark:text-zinc-300">
              Ô key bên cạnh là tuỳ chọn dự phòng: dán key Gemini của riêng bạn nếu muốn dùng thêm khi hết lượt dùng chung. Key được lưu trong tài khoản Firestore của chính bạn để đồng bộ giữa các thiết bị.
            </p>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:text-primary/80"
            >
              Mở Google AI Studio
              <ExternalLink className="h-4 w-4" />
            </a>
          </div>

          <div className="p-6">
            <label htmlFor="gemini-key" className="text-xs font-semibold uppercase text-zinc-500 dark:text-zinc-400">
              Gemini API Key cá nhân (tuỳ chọn dự phòng)
            </label>
            <div className="mt-3 flex flex-col gap-3 md:flex-row">
              <Input
                id="gemini-key"
                type="password"
                value={geminiApiKey}
                onChange={(event) => setGeminiApiKey(event.target.value)}
                placeholder="AIza..."
                className="h-11 flex-1 font-mono"
              />
              <Button type="button" variant="outline" onClick={handleTestGemini} disabled={isSaving} className="h-11 px-4">
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                Thử key
              </Button>
              <Button type="button" onClick={handleSaveKeys} disabled={isSaving} className="h-11 px-5">
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                Lưu key
              </Button>
            </div>
            <p className="mt-4 text-xs leading-5 text-zinc-500 dark:text-zinc-400">
              Khi deploy công khai, nên giới hạn key theo HTTP referrer trong Google Cloud để kiểm soát mức sử dụng.
            </p>
          </div>
        </div>
      </section>
    </motion.div>
  );
}
