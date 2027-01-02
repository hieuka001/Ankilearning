import { useEffect, useMemo, useRef, useState } from 'react';
import { Play, Search, SlidersHorizontal, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { Flashcard } from '../types';
import {
  CUSTOM_STUDY_LIMIT_MAX,
  CUSTOM_STUDY_LIMIT_MIN,
  DEFAULT_CUSTOM_STUDY,
  countCustomStudyMatches,
  normalizeCustomStudyOptions,
  selectCustomStudyCards,
  type CustomStudyOptions,
  type CustomStudyOrder,
} from '../lib/customStudy';

export interface CustomStudyDialogProps {
  open: boolean;
  onClose: () => void;
  /** Candidate cards (one deck or many); selection happens inside. */
  cards: Flashcard[];
  /** Deck names by id so `deck:<name>` queries work across decks. */
  deckNameById?: Record<string, string>;
  /** Prefilled search query, applied each time the dialog opens. */
  initialQuery?: string;
  /** Optional fuller prefill (e.g. from decodeCustomStudyParams). */
  initialOptions?: Partial<CustomStudyOptions>;
  /**
   * Called with the normalized options and the exact selected card ids
   * (in study order) when the user starts. The dialog closes itself right
   * after; the caller owns navigation/session creation and must honour
   * `options.reschedule` (false = practice, do not persist FSRS changes).
   */
  onStart: (options: CustomStudyOptions, selectedIds: string[]) => void;
}

const ORDER_LABELS: { value: CustomStudyOrder; label: string }[] = [
  { value: 'random', label: 'Ngẫu nhiên' },
  { value: 'due', label: 'Đến hạn' },
  { value: 'added', label: 'Mới thêm' },
  { value: 'lapses', label: 'Khó nhất' },
];

const QUERY_EXAMPLES = ['tag:quan-trong', 'is:due', 'flag:1', 'is:leech', 'prop:lapses>=3'];

function ToggleRow({
  id,
  label,
  description,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 py-1">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-sm font-medium">{label}</span>
        {description ? (
          <span className="block text-xs text-muted-foreground">{description}</span>
        ) : null}
      </label>
      {/* Padding keeps the tap target ≥44px even though the switch is 24px. */}
      <span className="-my-2.5 flex min-h-11 shrink-0 items-center px-1">
        <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} aria-label={label} />
      </span>
    </div>
  );
}

/**
 * "Học tuỳ chỉnh" (filtered/custom study) setup dialog: Anki-style search
 * query + limit + order + new/review/reschedule toggles, with a live
 * "Sẽ học X thẻ" count. Mobile-first: every control is at least 44px tall.
 */
export function CustomStudyDialog({
  open,
  onClose,
  cards,
  deckNameById,
  initialQuery,
  initialOptions,
  onStart,
}: CustomStudyDialogProps) {
  const [options, setOptions] = useState<CustomStudyOptions>(() =>
    normalizeCustomStudyOptions({
      ...DEFAULT_CUSTOM_STUDY,
      ...initialOptions,
      query: initialQuery ?? initialOptions?.query ?? DEFAULT_CUSTOM_STUDY.query,
    }),
  );
  const [limitText, setLimitText] = useState<string>(String(options.limit));

  // Re-apply the prefill each time the dialog opens (not on every render,
  // so typing is never wiped by a parent re-render).
  const wasOpen = useRef(false);
  const initialKey = JSON.stringify({ initialQuery, initialOptions });
  useEffect(() => {
    if (open && !wasOpen.current) {
      const parsed = JSON.parse(initialKey) as {
        initialQuery?: string;
        initialOptions?: Partial<CustomStudyOptions>;
      };
      const next = normalizeCustomStudyOptions({
        ...DEFAULT_CUSTOM_STUDY,
        ...parsed.initialOptions,
        query:
          parsed.initialQuery ??
          parsed.initialOptions?.query ??
          DEFAULT_CUSTOM_STUDY.query,
      });
      setOptions(next);
      setLimitText(String(next.limit));
    }
    wasOpen.current = open;
  }, [open, initialKey]);

  const patch = (partial: Partial<CustomStudyOptions>) =>
    setOptions((prev) => ({ ...prev, ...partial }));

  const ctx = useMemo(() => ({ deckNameById }), [deckNameById]);
  const normalized = useMemo(
    () => normalizeCustomStudyOptions(options),
    [options],
  );
  const selected = useMemo(
    () => selectCustomStudyCards(cards, normalized, ctx),
    [cards, normalized, ctx],
  );
  const matchCount = useMemo(
    () => countCustomStudyMatches(cards, normalized, ctx),
    [cards, normalized, ctx],
  );

  const appendExample = (example: string) => {
    const current = options.query.trim();
    if (current.split(/\s+/).includes(example)) return;
    patch({ query: current ? `${current} ${example}` : example });
  };

  const handleStart = () => {
    if (selected.length === 0) return;
    onStart(normalized, selected.map((card) => card.id));
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent showCloseButton={false} className="sm:max-w-lg">
        <button
          type="button"
          aria-label="Đóng"
          onClick={onClose}
          className="absolute top-1 right-1 flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          <X className="h-5 w-5" />
        </button>
        <DialogHeader className="pr-10">
          <DialogTitle className="flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5" />
            Học tuỳ chỉnh
          </DialogTitle>
          <DialogDescription>
            Chọn thẻ theo điều kiện để học một phiên riêng, ngoài lịch ôn thường ngày.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div>
            <label htmlFor="custom-study-query" className="mb-1.5 block text-sm font-medium">
              Điều kiện chọn thẻ
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="custom-study-query"
                value={options.query}
                onChange={(e) => patch({ query: e.target.value })}
                placeholder="Để trống = tất cả thẻ. Ví dụ: tag:quan-trong is:due"
                className="h-11 pl-9 text-base"
                autoComplete="off"
              />
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Cú pháp kiểu Anki: <code>tag:</code> nhãn, <code>deck:</code> bộ thẻ,{' '}
              <code>is:due</code> đến hạn, <code>is:new</code> thẻ mới,{' '}
              <code>flag:1</code> cờ đỏ, <code>-tag:x</code> loại trừ. Thẻ tạm dừng
              (suspended) chỉ vào phiên khi tìm <code>is:suspended</code>.
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {QUERY_EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => appendExample(example)}
                  className="flex min-h-11 items-center rounded-full border border-border bg-card px-3 text-xs font-medium transition hover:bg-muted active:scale-[0.97]"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="custom-study-limit" className="mb-1.5 block text-sm font-medium">
                Số thẻ tối đa
              </label>
              <Input
                id="custom-study-limit"
                type="number"
                inputMode="numeric"
                min={CUSTOM_STUDY_LIMIT_MIN}
                max={CUSTOM_STUDY_LIMIT_MAX}
                value={limitText}
                onChange={(e) => {
                  setLimitText(e.target.value);
                  const n = Number(e.target.value);
                  if (Number.isFinite(n) && e.target.value.trim() !== '') {
                    patch({ limit: n });
                  }
                }}
                onBlur={() => setLimitText(String(normalized.limit))}
                className="h-11 text-base"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Từ {CUSTOM_STUDY_LIMIT_MIN} đến {CUSTOM_STUDY_LIMIT_MAX} thẻ.
              </p>
            </div>
            <div>
              <label htmlFor="custom-study-order" className="mb-1.5 block text-sm font-medium">
                Thứ tự học
              </label>
              <select
                id="custom-study-order"
                value={options.order}
                onChange={(e) => patch({ order: e.target.value as CustomStudyOrder })}
                className="h-11 w-full rounded-lg border border-input bg-card px-3 text-base shadow-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 dark:bg-input/30"
              >
                {ORDER_LABELS.map(({ value, label }) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-muted-foreground">
                Khó nhất = nhiều lần quên (lapses) nhất trước.
              </p>
            </div>
          </div>

          <div className="divide-y divide-border rounded-xl border border-border px-3 py-1">
            <ToggleRow
              id="custom-study-new"
              label="Thẻ mới"
              description="Thẻ chưa học lần nào."
              checked={options.includeNew}
              onCheckedChange={(checked) => patch({ includeNew: checked })}
            />
            <ToggleRow
              id="custom-study-review"
              label="Thẻ ôn"
              description="Thẻ đang học / đang ôn / học lại."
              checked={options.includeReview}
              onCheckedChange={(checked) => patch({ includeReview: checked })}
            />
            <ToggleRow
              id="custom-study-reschedule"
              label="Tính vào lịch ôn"
              description="Tắt = luyện tập, không đổi lịch FSRS. Bật = chấm điểm cập nhật lịch như phiên thường."
              checked={options.reschedule}
              onCheckedChange={(checked) => patch({ reschedule: checked })}
            />
          </div>

          {!options.includeNew && !options.includeReview ? (
            <p className="text-sm text-destructive">
              Đang tắt cả thẻ mới và thẻ ôn nên không có thẻ nào để học.
            </p>
          ) : null}

          <p aria-live="polite" className="text-sm font-medium">
            Sẽ học {selected.length} thẻ
            {matchCount > selected.length ? (
              <span className="font-normal text-muted-foreground">
                {' '}
                (khớp {matchCount} thẻ, giới hạn {normalized.limit})
              </span>
            ) : null}
            {selected.length === 0 ? (
              <span className="font-normal text-muted-foreground">
                {' '}
                — thử nới điều kiện tìm kiếm.
              </span>
            ) : null}
          </p>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="lg"
            className="min-h-11 flex-1 sm:flex-none"
            onClick={onClose}
          >
            Huỷ
          </Button>
          <Button
            type="button"
            size="lg"
            className="min-h-11 flex-1 sm:flex-none"
            disabled={selected.length === 0}
            onClick={handleStart}
          >
            <Play className="h-4 w-4" />
            Bắt đầu học ({selected.length})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default CustomStudyDialog;
