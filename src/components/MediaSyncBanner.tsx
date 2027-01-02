import { useEffect, useState } from 'react';
import { Pause, Play, RefreshCw } from 'lucide-react';
import {
  getMediaSyncProgress,
  initMediaUploadQueue,
  pauseMediaSync,
  resumeMediaSync,
  subscribeMediaSync,
  type MediaSyncProgress,
} from '../lib/mediaStore';

/**
 * Thanh tiến trình đồng bộ media nền: hiện khi còn file đang chờ tải lên
 * (nhập bộ lớn như Destination), có tạm dừng/tiếp tục. Thẻ học được ngay
 * trong lúc media đồng bộ; đóng app mở lại hàng đợi tự chạy tiếp.
 */
export default function MediaSyncBanner({ userId }: { userId: string }) {
  const [progress, setProgress] = useState<MediaSyncProgress>(getMediaSyncProgress);

  useEffect(() => {
    initMediaUploadQueue(userId);
    return subscribeMediaSync(setProgress);
  }, [userId]);

  const remaining = progress.pending + progress.failed;
  if (!progress.active && remaining === 0 && !progress.error) return null;
  if (remaining === 0 && !progress.error) return null;

  const percent = progress.total > 0
    ? Math.min(100, Math.round((progress.done / progress.total) * 100))
    : 0;
  const eta = progress.etaSeconds && progress.etaSeconds > 5 && !progress.paused
    ? ` · còn khoảng ${progress.etaSeconds >= 60
      ? `${Math.ceil(progress.etaSeconds / 60)} phút`
      : `${progress.etaSeconds} giây`}`
    : '';

  return (
    <div className="mx-3 mt-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-950 shadow-sm dark:border-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-50 md:mx-6">
      <div className="flex items-center gap-3">
        <RefreshCw className={`h-4 w-4 shrink-0 ${progress.paused ? '' : 'animate-spin'}`} />
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-tight">
            {progress.error
              ? 'Đồng bộ media đang dừng'
              : `Đang đồng bộ media ${progress.done}/${progress.total} file (${percent}%)${eta}`}
          </p>
          <p className="mt-0.5 text-xs leading-snug opacity-80">
            {progress.error
              || 'Thẻ đã học được ngay; audio/ảnh tự tải nền, đóng app mở lại vẫn tiếp tục.'}
            {progress.failed > 0 && !progress.error
              ? ` ${progress.failed} file lỗi mạng sẽ thử lại khi bấm Tiếp tục.`
              : ''}
          </p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-emerald-200/70 dark:bg-emerald-900">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
        {progress.paused || progress.error ? (
          <button
            type="button"
            onClick={() => void resumeMediaSync(userId)}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white"
          >
            <Play className="h-3.5 w-3.5" /> Tiếp tục
          </button>
        ) : (
          <button
            type="button"
            onClick={pauseMediaSync}
            className="flex shrink-0 items-center gap-1.5 rounded-xl border border-emerald-300 px-3 py-2 text-xs font-bold dark:border-emerald-800"
          >
            <Pause className="h-3.5 w-3.5" /> Tạm dừng
          </button>
        )}
      </div>
    </div>
  );
}
