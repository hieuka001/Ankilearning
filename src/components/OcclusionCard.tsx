import type { OcclusionRect } from '../lib/occlusion';

/**
 * Hiển thị thẻ che ảnh (Image Occlusion) khi học.
 *
 * - Mặt trước (revealed = false): mọi vùng đều bị che kín; vùng đang hỏi
 *   (activeId) tô đỏ nổi bật, các vùng còn lại tô xám đậm — kiểu Anki
 *   "che một, đoán một".
 * - Mặt sau (revealed = true): mode 'hide-one' chỉ mở vùng đang hỏi,
 *   các vùng khác vẫn che; mode 'hide-all' mở toàn bộ. Không có
 *   activeId thì revealed mở toàn bộ ở cả hai mode.
 * - Bấm/chạm vào ảnh gọi onReveal (nếu có); phím Enter/Space cũng vậy.
 */
export interface OcclusionCardProps {
  imageSrc: string;
  rects: OcclusionRect[];
  activeId?: string;
  revealed: boolean;
  onReveal?: () => void;
  mode?: 'hide-one' | 'hide-all';
  header?: string;
  footer?: string;
}

export default function OcclusionCard({
  imageSrc,
  rects,
  activeId,
  revealed,
  onReveal,
  mode = 'hide-one',
  header,
  footer,
}: OcclusionCardProps) {
  const isCovered = (rect: OcclusionRect): boolean => {
    if (!revealed) return true;
    if (mode === 'hide-all' || !activeId) return false;
    return rect.id !== activeId;
  };
  const tappable = Boolean(onReveal) && !revealed;

  return (
    <div className="space-y-3">
      {header ? (
        <p className="text-center text-base font-bold text-zinc-800 dark:text-zinc-100">{header}</p>
      ) : null}
      <div
        role={tappable ? 'button' : undefined}
        tabIndex={tappable ? 0 : undefined}
        aria-label={tappable ? 'Bấm để hiện đáp án' : undefined}
        onClick={tappable ? onReveal : undefined}
        onKeyDown={
          tappable
            ? (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onReveal?.();
                }
              }
            : undefined
        }
        className={`relative mx-auto w-full select-none overflow-hidden rounded-2xl bg-zinc-100 dark:bg-white/5 ${
          tappable ? 'cursor-pointer' : ''
        }`}
      >
        <img
          src={imageSrc}
          alt="Ảnh che khuyết"
          draggable={false}
          className="block h-auto w-full"
        />
        {rects.map((rect, index) => {
          const covered = isCovered(rect);
          const active = rect.id === activeId;
          return (
            <div
              key={rect.id}
              aria-hidden="true"
              className={
                covered
                  ? active
                    ? 'absolute rounded-[4px] border-2 border-rose-200 bg-rose-500 shadow-md'
                    : 'absolute rounded-[4px] border border-zinc-500 bg-zinc-700'
                  : active && mode === 'hide-one'
                    ? 'pointer-events-none absolute rounded-[4px] border-2 border-dashed border-emerald-500'
                    : 'pointer-events-none absolute'
              }
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            >
              {covered ? (
                <span className="absolute left-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-black/35 px-1 text-[11px] font-extrabold text-white">
                  {index + 1}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {footer ? (
        <p className="text-center text-sm font-medium text-zinc-600 dark:text-zinc-300">{footer}</p>
      ) : null}
      {tappable ? (
        <p className="text-center text-xs font-semibold text-zinc-500 dark:text-zinc-400">
          Chạm vào ảnh để hiện đáp án
        </p>
      ) : null}
    </div>
  );
}
