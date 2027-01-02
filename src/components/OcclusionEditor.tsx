import { useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { Check, Plus, Trash2, Undo2 } from 'lucide-react';
import {
  OCCLUSION_MIN_SIZE,
  clampRect,
  createOcclusionId,
  moveRect,
  rectFromDrag,
  resizeRect,
} from '../lib/occlusion';
import type { OcclusionHandle, OcclusionRect } from '../lib/occlusion';

/**
 * Trình soạn vùng che ảnh (Image Occlusion), cảm ứng + chuột qua
 * Pointer Events, mobile-first:
 * - Kéo trên vùng trống của ảnh: tạo vùng che mới.
 * - Kéo một vùng: di chuyển; kéo góc của vùng đang chọn: đổi kích thước.
 * - Chạm vùng: chọn; chạm vùng trống: bỏ chọn.
 * - Nút Thêm vùng che / Xoá vùng / Hoàn tác, đếm số vùng; phím Delete
 *   xoá vùng đang chọn, Ctrl+Z hoàn tác, phím mũi tên dịch vùng.
 *
 * Component tự giữ state (initialRects chỉ là giá trị khởi tạo — muốn
 * nạp bộ vùng khác thì remount bằng key). Mọi thay đổi đều báo qua
 * onChange; onSave (nếu có) hiện thêm nút "Lưu vùng che".
 */
export interface OcclusionEditorProps {
  imageSrc: string;
  initialRects?: OcclusionRect[];
  onChange: (rects: OcclusionRect[]) => void;
  onSave?: (rects: OcclusionRect[]) => void;
}

interface DragState {
  pointerId: number;
  mode: 'create' | 'move' | 'resize';
  startX: number;
  startY: number;
  /** Toàn bộ rects lúc bắt đầu kéo — cơ sở tính delta và hoàn tác. */
  snapshot: OcclusionRect[];
  historyPushed: boolean;
  moved: boolean;
  rectId?: string;
  handle?: OcclusionHandle;
  orig?: OcclusionRect;
  draftId?: string;
}

const HANDLES: { handle: OcclusionHandle; className: string; cursor: string }[] = [
  { handle: 'nw', className: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2', cursor: 'cursor-nwse-resize' },
  { handle: 'ne', className: 'right-0 top-0 translate-x-1/2 -translate-y-1/2', cursor: 'cursor-nesw-resize' },
  { handle: 'sw', className: 'bottom-0 left-0 -translate-x-1/2 translate-y-1/2', cursor: 'cursor-nesw-resize' },
  { handle: 'se', className: 'bottom-0 right-0 translate-x-1/2 translate-y-1/2', cursor: 'cursor-nwse-resize' },
];

const TOOLBAR_BUTTON =
  'flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-bold transition-all disabled:cursor-not-allowed disabled:opacity-40';

export default function OcclusionEditor({
  imageSrc,
  initialRects,
  onChange,
  onSave,
}: OcclusionEditorProps) {
  const [rects, setRects] = useState<OcclusionRect[]>(() =>
    (initialRects ?? []).map((rect) => clampRect(rect)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<OcclusionRect | null>(null);
  const [history, setHistory] = useState<OcclusionRect[][]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);

  const commit = (next: OcclusionRect[]) => {
    setRects(next);
    onChange(next);
  };

  const pushHistory = (snapshot: OcclusionRect[]) => {
    setHistory((prev) => [...prev.slice(-49), snapshot]);
  };

  const normalizedPoint = (event: ReactPointerEvent): { x: number; y: number } | null => {
    const box = containerRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = normalizedPoint(event);
    if (!point) return;
    event.preventDefault();
    containerRef.current?.setPointerCapture(event.pointerId);

    const target = event.target as HTMLElement;
    const handleEl = target.closest<HTMLElement>('[data-occ-handle]');
    const rectEl = target.closest<HTMLElement>('[data-occ-rect]');
    const rectId = handleEl?.dataset.occRect ?? rectEl?.dataset.occRect;
    const orig = rectId ? rects.find((rect) => rect.id === rectId) : undefined;

    if (handleEl && orig) {
      setSelectedId(orig.id);
      dragRef.current = {
        pointerId: event.pointerId,
        mode: 'resize',
        startX: point.x,
        startY: point.y,
        snapshot: rects,
        historyPushed: false,
        moved: false,
        rectId: orig.id,
        handle: handleEl.dataset.occHandle as OcclusionHandle,
        orig,
      };
    } else if (orig) {
      setSelectedId(orig.id);
      dragRef.current = {
        pointerId: event.pointerId,
        mode: 'move',
        startX: point.x,
        startY: point.y,
        snapshot: rects,
        historyPushed: false,
        moved: false,
        rectId: orig.id,
        orig,
      };
    } else {
      dragRef.current = {
        pointerId: event.pointerId,
        mode: 'create',
        startX: point.x,
        startY: point.y,
        snapshot: rects,
        historyPushed: false,
        moved: false,
        draftId: createOcclusionId(),
      };
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const point = normalizedPoint(event);
    if (!point) return;
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 0.002) return;
    drag.moved = true;

    if (drag.mode === 'create') {
      setDraft(rectFromDrag(drag.startX, drag.startY, point.x, point.y, drag.draftId));
      return;
    }
    if (!drag.orig || !drag.rectId) return;
    if (!drag.historyPushed) {
      pushHistory(drag.snapshot);
      drag.historyPushed = true;
    }
    const updated =
      drag.mode === 'move'
        ? moveRect(drag.orig, dx, dy)
        : resizeRect(drag.orig, drag.handle ?? 'se', dx, dy);
    commit(drag.snapshot.map((rect) => (rect.id === drag.rectId ? updated : rect)));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;

    if (drag.mode === 'create') {
      const finished = draft;
      setDraft(null);
      if (
        !cancelled &&
        finished &&
        finished.w >= OCCLUSION_MIN_SIZE &&
        finished.h >= OCCLUSION_MIN_SIZE
      ) {
        pushHistory(drag.snapshot);
        setSelectedId(finished.id);
        commit([...drag.snapshot, finished]);
      } else if (!cancelled && !drag.moved) {
        // Chạm vào vùng trống: bỏ chọn.
        setSelectedId(null);
      }
      return;
    }
    if (cancelled && drag.moved) {
      if (drag.historyPushed) setHistory((prev) => prev.slice(0, -1));
      commit(drag.snapshot);
    }
  };

  const addRect = () => {
    const offset = (rects.length % 5) * 0.03;
    const rect = clampRect({
      id: createOcclusionId(),
      x: 0.35 + offset,
      y: 0.4 + offset,
      w: 0.3,
      h: 0.15,
    });
    pushHistory(rects);
    setSelectedId(rect.id);
    commit([...rects, rect]);
  };

  const deleteSelected = () => {
    if (!selectedId) return;
    pushHistory(rects);
    setSelectedId(null);
    commit(rects.filter((rect) => rect.id !== selectedId));
  };

  const undo = () => {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory((prev) => prev.slice(0, -1));
    if (selectedId && !previous.some((rect) => rect.id === selectedId)) setSelectedId(null);
    commit(previous);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      undo();
      return;
    }
    if (!selectedId) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      deleteSelected();
      return;
    }
    const step = event.shiftKey ? 0.05 : 0.01;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = delta[event.key];
    if (!move) return;
    event.preventDefault();
    pushHistory(rects);
    commit(rects.map((rect) => (rect.id === selectedId ? moveRect(rect, move[0], move[1]) : rect)));
  };

  const selectedIndex = rects.findIndex((rect) => rect.id === selectedId);

  return (
    <div className="space-y-3" tabIndex={0} onKeyDown={handleKeyDown}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={addRect}
          disabled={!imageSrc}
          className={`${TOOLBAR_BUTTON} bg-emerald-600 text-white shadow-md shadow-emerald-600/25 hover:bg-emerald-700`}
        >
          <Plus size={16} />
          Thêm vùng che
        </button>
        <button
          type="button"
          onClick={deleteSelected}
          disabled={!selectedId}
          className={`${TOOLBAR_BUTTON} bg-zinc-100 text-rose-600 hover:bg-rose-50 dark:bg-white/5 dark:text-rose-300 dark:hover:bg-rose-500/10`}
        >
          <Trash2 size={16} />
          Xoá vùng
        </button>
        <button
          type="button"
          onClick={undo}
          disabled={history.length === 0}
          className={`${TOOLBAR_BUTTON} bg-zinc-100 text-zinc-700 hover:bg-zinc-200 dark:bg-white/5 dark:text-zinc-200 dark:hover:bg-white/10`}
        >
          <Undo2 size={16} />
          Hoàn tác
        </button>
        {onSave ? (
          <button
            type="button"
            onClick={() => onSave(rects)}
            className={`${TOOLBAR_BUTTON} bg-emerald-600 text-white shadow-md shadow-emerald-600/25 hover:bg-emerald-700`}
          >
            <Check size={16} />
            Lưu vùng che
          </button>
        ) : null}
        <span className="ml-auto text-xs font-semibold text-zinc-500 dark:text-zinc-400">
          {rects.length} vùng che
          {selectedIndex >= 0 ? ` · đang chọn vùng ${selectedIndex + 1}` : ''}
        </span>
      </div>

      {imageSrc ? (
        <div
          ref={containerRef}
          aria-label="Ảnh soạn vùng che: kéo để tạo vùng, kéo vùng để di chuyển, kéo góc để đổi kích thước"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => endDrag(event, false)}
          onPointerCancel={(event) => endDrag(event, true)}
          className="relative w-full touch-none select-none rounded-2xl bg-zinc-100 dark:bg-white/5"
        >
          <img
            src={imageSrc}
            alt="Ảnh cần che khuyết"
            draggable={false}
            className="pointer-events-none block h-auto w-full rounded-2xl"
          />
          {rects.map((rect, index) => {
            const selected = rect.id === selectedId;
            return (
              <div
                key={rect.id}
                data-occ-rect={rect.id}
                className={`absolute cursor-move touch-none rounded-[4px] ${
                  selected
                    ? 'z-10 border-2 border-emerald-400 bg-emerald-500/40'
                    : 'border-2 border-rose-300 bg-rose-500/60'
                }`}
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.w * 100}%`,
                  height: `${rect.h * 100}%`,
                }}
              >
                <span className="pointer-events-none absolute left-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-black/35 px-1 text-[11px] font-extrabold text-white">
                  {index + 1}
                </span>
                {selected
                  ? HANDLES.map(({ handle, className, cursor }) => (
                      <span
                        key={handle}
                        data-occ-handle={handle}
                        data-occ-rect={rect.id}
                        aria-hidden="true"
                        className={`absolute flex h-8 w-8 touch-none items-center justify-center ${className} ${cursor}`}
                      >
                        <span className="pointer-events-none h-3.5 w-3.5 rounded-full border-2 border-emerald-600 bg-white shadow" />
                      </span>
                    ))
                  : null}
              </div>
            );
          })}
          {draft ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-20 rounded-[4px] border-2 border-dashed border-emerald-400 bg-emerald-500/30"
              style={{
                left: `${draft.x * 100}%`,
                top: `${draft.y * 100}%`,
                width: `${draft.w * 100}%`,
                height: `${draft.h * 100}%`,
              }}
            />
          ) : null}
        </div>
      ) : (
        <div className="flex h-48 items-center justify-center rounded-2xl bg-zinc-100 text-sm font-semibold text-zinc-500 dark:bg-white/5 dark:text-zinc-400">
          Chưa có ảnh để che
        </div>
      )}

      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
        Kéo trên ảnh để tạo vùng che. Kéo vùng để di chuyển, kéo góc của vùng đang chọn để đổi
        kích thước, chạm vùng để chọn.
      </p>
    </div>
  );
}
