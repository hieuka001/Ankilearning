import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import DOMPurify from 'dompurify';
import { AnimatePresence, motion } from 'motion/react';
import { Archive, Ban, Lightbulb, RotateCcw, Volume2, X } from 'lucide-react';
import AudioButton from '../components/AudioButton';
import type { Flashcard } from '../types';
import {
  formatScheduledDelay,
  normalizeCardSchedule,
  type SchedulerRating,
  type SchedulerResult,
} from '../lib/spacedRepetition';
import { Button } from '@/components/ui/button';
import { useGestureSwipe } from './useGestureSwipe';
import { clozeToPlainText, parseClozeText, renderClozeBack, renderClozeFront } from './cloze';
import { cleanAnkiTemplateSyntax, extractCardHint, removeHintFromHtml } from '../lib/ankiContent';
import { checkTypeAnswer } from '../lib/typeAnswer';
import { parseOcclusion } from '../lib/occlusion';
import OcclusionCard from '../components/OcclusionCard';
import VoiceCompare from '../components/VoiceCompare';
import { useResolvedMediaHtml, useResolvedMediaSrc } from '../lib/useMedia';

interface RatingPreview {
  rating: SchedulerRating;
  result: SchedulerResult;
}

interface ReviewCardProps {
  card: Flashcard;
  isFlipped: boolean;
  currentIndex: number;
  totalCards: number;
  ratingPreviews: RatingPreview[];
  onFlip: () => void;
  onRate: (rating: SchedulerRating) => void | Promise<void>;
  onClose: () => void;
  onBury: () => void;
  onSuspend: () => void;
  onSpeak?: (text: string) => void;
  busy?: boolean;
}

const ratingMeta: Record<SchedulerRating, { label: string; color: string; text: string }> = {
  again: { label: 'Quên', color: 'bg-rose-500 hover:bg-rose-600', text: 'text-rose-500' },
  hard: { label: 'Khó', color: 'bg-amber-500 hover:bg-amber-600', text: 'text-amber-500' },
  good: { label: 'Tốt', color: 'bg-blue-600 hover:bg-blue-700', text: 'text-blue-600' },
  easy: { label: 'Dễ', color: 'bg-emerald-600 hover:bg-emerald-700', text: 'text-emerald-600' },
};

/** Vietnamese labels for the FSRS card states (engine values stay English). */
const stateLabels: Record<string, string> = {
  new: 'Mới',
  learning: 'Đang học',
  review: 'Ôn tập',
  relearning: 'Học lại',
};

const stateLabelFor = (state: string) => stateLabels[state] ?? state;

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const markdownImagePattern =
  /!\[([^\]\n]*)\]\s*\(\s*(<?https?:\/\/[^)\s>]+>?)\s*(?:"[^"]*"|'[^']*')?\s*\)/gi;
const plainUrlPattern = /https?:\/\/[^\s<>"']+/gi;

function normalizeUrl(value: string) {
  const cleanValue = value.trim().replace(/^<|>$/g, '');
  try {
    const url = new URL(cleanValue);
    if (url.hostname.toLowerCase() === 'github.com') {
      const [, owner, repo, blob, branch, ...pathParts] = url.pathname.split('/');
      if (owner && repo && blob === 'blob' && branch && pathParts.length > 0) {
        return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${pathParts.join('/')}`;
      }
    }
  } catch {
    return cleanValue;
  }
  return cleanValue;
}

function isLikelyImageUrl(value: string) {
  try {
    const url = new URL(normalizeUrl(value));
    const host = url.hostname.toLowerCase();
    const path = `${url.pathname}${url.search}`.toLowerCase();
    return (
      /\.(avif|bmp|gif|jpe?g|png|svg|webp)(\?|#|$)/i.test(path) ||
      host === 'raw.githubusercontent.com' ||
      host.endsWith('.githubusercontent.com') ||
      host.includes('firebasestorage.googleapis.com') ||
      host.includes('googleusercontent.com')
    );
  } catch {
    return false;
  }
}

function renderImageTag(src: string, alt = '') {
  return `<figure><img src="${escapeHtml(normalizeUrl(src))}" alt="${escapeHtml(alt)}" /></figure>`;
}

function renderTextWithImageUrls(text: string) {
  let html = '';
  let lastIndex = 0;

  text.replace(plainUrlPattern, (match, offset) => {
    const trailing = match.match(/[),.;!?]+$/)?.[0] || '';
    const src = trailing ? match.slice(0, -trailing.length) : match;

    html += escapeHtml(text.slice(lastIndex, offset)).replace(/\n/g, '<br />');
    html += isLikelyImageUrl(src)
      ? renderImageTag(src)
      : escapeHtml(match);
    if (trailing && isLikelyImageUrl(src)) html += escapeHtml(trailing);
    lastIndex = offset + match.length;
    return match;
  });

  html += escapeHtml(text.slice(lastIndex)).replace(/\n/g, '<br />');
  return html;
}

function renderPlainReviewContent(rawContent: string) {
  let html = '';
  let lastIndex = 0;

  rawContent.replace(markdownImagePattern, (match, alt, src, offset) => {
    html += renderTextWithImageUrls(rawContent.slice(lastIndex, offset));
    html += renderImageTag(src, alt);
    lastIndex = offset + match.length;
    return match;
  });

  html += renderTextWithImageUrls(rawContent.slice(lastIndex));
  return html.trim() ? `<div>${html}</div>` : '';
}

function renderMarkdownImagesInHtml(rawContent: string) {
  return rawContent.replace(markdownImagePattern, (_match, alt, src) => renderImageTag(src, alt));
}

/**
 * Card content is untrusted (own decks, imported .apkg decks, public decks),
 * so it is sanitized with DOMPurify before hitting dangerouslySetInnerHTML.
 * The previous hand-rolled DOMParser sanitizer had known bypass classes
 * (control-character-obfuscated URL schemes, mXSS via svg/math re-parsing);
 * DOMPurify handles those. The allowlist mirrors the old one, extended with
 * audio/source so imported Anki sound tags survive.
 */
const reviewSanitizeConfig = {
  ALLOWED_TAGS: [
    'a', 'article', 'audio', 'b', 'blockquote', 'br', 'code', 'details', 'div', 'em', 'figure',
    'figcaption', 'h1', 'h2', 'h3', 'h4', 'hr', 'i', 'img', 'li', 'mark', 'ol', 'p', 'pre',
    'rp', 'rt', 'ruby', 'small', 'source', 'span', 'strong', 'sub', 'summary', 'sup', 'table',
    'tbody', 'td', 'th', 'thead', 'tr', 'u', 'ul',
  ],
  ALLOWED_ATTR: [
    'alt', 'aria-label', 'class', 'colspan', 'controls', 'hidden', 'href', 'lang', 'rowspan',
    'src', 'title',
  ],
  // Media-by-hash refs (media://<sha256>) must survive sanitizing; they are
  // resolved to blob URLs right after. Everything else keeps DOMPurify's
  // default safe schemes.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|callto|sms|cid|xmpp|matrix):|media:\/\/[a-f0-9]{64}|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i,
};

function sanitizeReviewHtml(rawContent: string) {
  // Thẻ đã nhập từ trước có thể còn cú pháp template Anki trong nội dung
  // ({{#PoS1}} (n) {{/PoS1}}, nhãn "▶ Hint"...) — dọn ngay khi hiển thị để
  // không phải nhập lại bộ thẻ. Cloze {{cN::...}} được giữ cho renderer.
  const cleanedContent = cleanAnkiTemplateSyntax(rawContent || '');
  const htmlReadyContent = renderMarkdownImagesInHtml(cleanedContent);
  const looksLikeHtml = /<\/?[a-z][\s\S]*>/i.test(htmlReadyContent);
  const source = looksLikeHtml ? htmlReadyContent : renderPlainReviewContent(cleanedContent);

  if (typeof window === 'undefined') return source;

  const clean = DOMPurify.sanitize(source, reviewSanitizeConfig);

  // Presentation pass over the ALREADY-sanitized markup (same behaviour as
  // the old sanitizer): links open in a new tab, images lazy-load and are
  // marked so the click-to-zoom handler can find them.
  const doc = new DOMParser().parseFromString(`<div>${clean}</div>`, 'text/html');
  doc.body.querySelectorAll('a').forEach((element) => {
    element.setAttribute('target', '_blank');
    element.setAttribute('rel', 'noopener noreferrer');
  });
  // Cùng một ảnh có thể xuất hiện hai lần trong một mặt thẻ (template
  // FrontSide + trường ảnh riêng) — chỉ giữ lần đầu tiên.
  const seenImageSources = new Set<string>();
  doc.body.querySelectorAll('img').forEach((element) => {
    const src = element.getAttribute('src') || '';
    if (src && seenImageSources.has(src)) {
      const figure = element.closest('figure');
      if (figure && figure.querySelectorAll('img').length === 1) figure.remove();
      else element.remove();
      return;
    }
    if (src) seenImageSources.add(src);
    element.setAttribute('loading', 'lazy');
    element.setAttribute('decoding', 'async');
    element.setAttribute('referrerpolicy', 'no-referrer');
    element.setAttribute('data-review-image', 'true');
  });

  return doc.body.firstElementChild?.innerHTML || '';
}

/**
 * New cloze/reversed card model (round 3 contract). The fields live on
 * Flashcard per the shared contract; the structural view here keeps this
 * file compiling regardless of the order the model workstream lands in.
 */
type ClozeCardFields = {
  cardType?: 'basic' | 'reversed' | 'cloze' | 'occlusion';
  clozeText?: string;
  clozeIndex?: number;
};

const clozeFieldsOf = (card: Flashcard) => card as Flashcard & ClozeCardFields;

/**
 * Resolves the renderable cloze source for a NEW-model cloze card, or null
 * when the card is not one / its cloze data is missing or unparseable —
 * callers then fall back to the plain front/back rendering (no crash).
 */
function clozeRenderSource(card: Flashcard): { clozeText: string; clozeIndex: number } | null {
  const fields = clozeFieldsOf(card);
  if (fields.cardType !== 'cloze') return null;
  if (typeof fields.clozeText !== 'string' || !fields.clozeText) return null;
  if (typeof fields.clozeIndex !== 'number' || !Number.isFinite(fields.clozeIndex)) return null;
  const parsed = parseClozeText(fields.clozeText);
  if (!parsed.valid || !parsed.indexes.includes(fields.clozeIndex)) return null;
  return { clozeText: fields.clozeText, clozeIndex: fields.clozeIndex };
}

/** Small type chip shown on the card while studying (null for basic cards). */
function cardTypeChipLabel(card: Flashcard): string | null {
  const { cardType } = clozeFieldsOf(card);
  if (cardType === 'cloze' || card.type === 'cloze') return 'Cloze';
  if (cardType === 'reversed') return 'Đảo ngược';
  if ((card as Flashcard).cardType === 'occlusion') return 'Che ảnh';
  return null;
}

/**
 * Text handed to TTS. Cloze cards must never read the raw `{{cN::...}}`
 * markup: new-model cards read the filled-in cloze text, legacy cloze
 * cards (markup stored in front/back) get the same treatment per side.
 */
function speakTextForSide(card: Flashcard, isBackSide: boolean): string {
  const cloze = clozeRenderSource(card);
  if (cloze) return clozeToPlainText(cleanAnkiTemplateSyntax(cloze.clozeText));
  const raw = cleanAnkiTemplateSyntax(isBackSide ? card.back : card.front, {
    preserveCloze: card.type === 'cloze',
  });
  if (card.type === 'cloze') return clozeToPlainText(raw);
  return raw;
}

function contentForSide(card: Flashcard, isFlipped: boolean) {
  // New-model cloze: render from clozeText/clozeIndex (Anki semantics —
  // the active deletion is blanked on the front, highlighted on the back;
  // sibling deletions always show their answers). The result flows through
  // sanitizeReviewHtml like every other content path below.
  const cloze = clozeRenderSource(card);
  if (cloze) {
    return isFlipped
      ? renderClozeBack(cloze.clozeText, cloze.clozeIndex)
      : renderClozeFront(cloze.clozeText, cloze.clozeIndex);
  }

  const isBackSide = isFlipped;
  const rawContent = isBackSide ? card.back : card.front;
  const content = cleanAnkiTemplateSyntax(rawContent || '');
  if (card.type !== 'cloze') return content;
  return isFlipped
    ? content.replace(/\{\{c\d+::(.*?)\}\}/g, '<mark>$1</mark>')
    : content.replace(/\{\{c\d+::(.*?)\}\}/g, '<span class="rounded-md bg-zinc-200 px-2 py-1 text-zinc-500 dark:bg-white/10">[...]</span>');
}

/**
 * Ảnh riêng của một mặt thẻ (imageUrl + frontImages/backImages), khử trùng
 * lặp và bỏ những ảnh đã nhúng sẵn trong HTML của mặt đó — trước đây cùng
 * một ảnh hiện cả ở đầu thẻ lẫn trong nội dung.
 */
function sideImagesNotInHtml(card: Flashcard, isBackSide: boolean, html: string): string[] {
  const candidates = isBackSide
    ? [card.backImageUrl, ...(card.backImages || [])]
    : [card.imageUrl, ...(card.frontImages || [])];
  return Array.from(new Set(candidates.filter((src): src is string => Boolean(src))))
    .filter((src) => !html.includes(src) && !html.includes(src.replace(/&/g, '&amp;')));
}

function ReviewImage({
  src,
  alt,
  onZoom,
  tabIndex = 0,
}: {
  src?: string;
  alt: string;
  onZoom: (src: string) => void;
  tabIndex?: number;
}) {
  const resolvedSrc = useResolvedMediaSrc(src);
  if (!src) return null;
  return (
    <button
      type="button"
      data-no-card-swipe="true"
      tabIndex={tabIndex}
      aria-label={`Phóng to ảnh: ${alt}`}
      title="Phóng to ảnh"
      className="mx-auto block max-w-full overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 dark:border-white/10 dark:bg-white/5"
      onClick={(event) => {
        event.stopPropagation();
        if (resolvedSrc) onZoom(resolvedSrc);
      }}
    >
      <img
        src={resolvedSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className="max-h-[45vh] max-w-full object-contain"
      />
    </button>
  );
}

function RatingButton({
  rating,
  preview,
  disabled,
  shortcut,
  onRate,
}: {
  rating: SchedulerRating;
  preview: string;
  disabled?: boolean;
  /** 1-based keyboard shortcut (keys 1-4), in ratingPreviews order. */
  shortcut?: number;
  onRate: (rating: SchedulerRating) => void;
}) {
  const meta = ratingMeta[rating];
  return (
    <Button
      type="button"
      disabled={disabled}
      onClick={() => onRate(rating)}
      aria-label={shortcut ? `${meta.label} (phím ${shortcut})` : meta.label}
      title={shortcut ? `Phím tắt: ${shortcut}` : undefined}
      className={`${meta.color} h-16 flex-1 rounded-xl text-white shadow-lg shadow-zinc-950/10 transition-transform active:scale-95 disabled:opacity-60`}
    >
      <span className="flex flex-col items-center leading-none">
        <span className="text-sm font-semibold">{meta.label}</span>
        <span className="mt-2 text-[10px] font-black uppercase tracking-wide text-white/80">{preview}</span>
      </span>
    </Button>
  );
}

export const ReviewCard = memo(function ReviewCard({
  card,
  isFlipped,
  currentIndex,
  totalCards,
  ratingPreviews,
  onFlip,
  onRate,
  onClose,
  onBury,
  onSuspend,
  onSpeak,
  busy,
}: ReviewCardProps) {
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  // Mặt sau chỉ sanitize khi lật lần đầu: sanitize cả 2 mặt ngay từ đầu
  // (DOMPurify + DOMParser + querySelectorAll ×2) khiến thẻ dài/nhiều ảnh
  // trả giá gấp đôi ngay khi thẻ xuất hiện. Sau lần lật đầu, kết quả được
  // giữ lại nên lật qua lại không tính lại (F4).
  const [hasFlipped, setHasFlipped] = useState(false);
  useEffect(() => {
    if (isFlipped) setHasFlipped(true);
  }, [isFlipped]);
  const schedule = useMemo(() => normalizeCardSchedule(card), [card]);
  // Gợi ý ẩn (trường Hint của Anki, vd Destination "v____e"): ẩn mặc định,
  // bấm "Hiện gợi ý" mới hiện; bản nhập cũ in thẳng gợi ý lên mặt thẻ thì
  // gỡ khỏi HTML mặt trước. Thẻ mới -> ẩn lại.
  const cardHint = useMemo(() => extractCardHint(card), [card]);
  const [hintShown, setHintShown] = useState(false);
  useEffect(() => {
    setHintShown(false);
  }, [card.id]);
  // Gõ đáp án kiểu Anki {{type:...}}: bật/tắt nhớ trong máy, thẻ mới xoá ô gõ.
  const [typeMode, setTypeMode] = useState(() => {
    try { return localStorage.getItem('ankilearning:type-answer') === '1'; } catch { return false; }
  });
  const [typed, setTyped] = useState('');
  useEffect(() => { setTyped(''); }, [card.id]);
  const toggleTypeMode = useCallback(() => {
    setTypeMode((v) => {
      try { localStorage.setItem('ankilearning:type-answer', v ? '0' : '1'); } catch { /* ignore */ }
      return !v;
    });
  }, []);
  const frontHtmlRaw = useMemo(
    () => sanitizeReviewHtml(removeHintFromHtml(contentForSide(card, false), cardHint)),
    [card, cardHint],
  );
  const backHtmlRaw = useMemo(
    () => (hasFlipped ? sanitizeReviewHtml(contentForSide(card, true)) : ''),
    [card, hasFlipped],
  );
  // Media-by-hash: media:// refs inside HTML -> cached blob URLs.
  const frontHtml = useResolvedMediaHtml(frontHtmlRaw, card.ownerId);
  const backHtml = useResolvedMediaHtml(backHtmlRaw, card.ownerId);
  const typeChip = cardTypeChipLabel(card);
  // Che ảnh (image occlusion): dữ liệu vùng che lưu ở card.occlusion,
  // ảnh ở imageUrl/frontImages (hoặc kèm trong dữ liệu khi nhập Anki gốc).
  const occlusion = useMemo(() => parseOcclusion(card.occlusion), [card.occlusion]);
  const occlusionImageRaw = occlusion?.image || card.imageUrl || card.frontImages?.[0] || '';
  const occlusionImage = useResolvedMediaSrc(occlusionImageRaw || undefined, card.ownerId) || '';
  const isOcclusion = Boolean(occlusion && occlusion.rects.length > 0 && occlusionImage);
  const [voiceOpen, setVoiceOpen] = useState(false);
  useEffect(() => { setVoiceOpen(false); }, [card.id]);
  // MathJax/LaTeX: chỉ tải khi thẻ thật sự chứa công thức.
  useEffect(() => {
    const html = frontHtml + backHtml;
    if (!/\\\(|\\\[|\$\$/.test(html)) return;
    const w = window as unknown as { MathJax?: { typesetPromise?: () => Promise<void> } };
    const typeset = () => { w.MathJax?.typesetPromise?.().catch(() => undefined); };
    if (w.MathJax?.typesetPromise) { typeset(); return; }
    if (document.getElementById('mathjax-script')) return;
    const script = document.createElement('script');
    script.id = 'mathjax-script';
    script.src = 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js';
    script.async = true;
    script.onload = typeset;
    document.head.appendChild(script);
  }, [frontHtml, backHtml]);

  const handleRate = useCallback((rating: SchedulerRating) => {
    if (busy) return;
    onRate(rating);
  }, [busy, onRate]);

  const { targetRef, style, activeRating } = useGestureSwipe({
    disabled: busy || !isFlipped,
    onSwipe: handleRate,
  });

  const handleHtmlClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const img = target?.closest('img');
    const src = img?.getAttribute('src');
    if (src) {
      event.stopPropagation();
      setZoomImage(src);
    }
  }, []);

  return (
    <section className="mx-auto flex min-h-[calc(100vh-148px)] w-full flex-col items-center justify-center gap-4 px-3 pb-4 pt-[calc(1rem+env(safe-area-inset-top))]">
      <div className="flex w-full max-w-[420px] items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {/* Exit must be unmissable on phones (user report 2027-01-02):
              48px tall, labelled, solid background — the old 40px ghost
              X was hard to tap, especially under the notch. */}
          <Button
            type="button"
            variant="outline"
            className="h-12 min-w-[104px] gap-1.5 rounded-2xl border-zinc-300 bg-white px-4 text-base font-bold text-zinc-900 shadow-sm active:scale-95 dark:border-white/20 dark:bg-zinc-900 dark:text-white"
            onClick={onClose}
            aria-label="Thoát phiên học"
            title="Thoát phiên học"
          >
            <X className="h-5 w-5" />
            Thoát
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 rounded-xl" onClick={onBury} aria-label="Bury thẻ đến ngày mai" title="Bury — để thẻ này sang ngày mai">
            <Archive className="h-5 w-5" />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 rounded-xl" onClick={onSuspend} aria-label="Tạm dừng thẻ" title="Suspend — tạm dừng thẻ, không ôn nữa cho tới khi mở lại">
            <Ban className="h-5 w-5" />
          </Button>
        </div>
        <div className="min-w-0 flex-1 text-right">
          <p className="text-xs font-semibold tabular-nums text-zinc-500 dark:text-zinc-400">{currentIndex + 1} / {totalCards}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-white/10">
            <motion.div
              className="h-full rounded-full bg-zinc-950 dark:bg-white"
              animate={{ width: `${Math.max(0, ((currentIndex + 1) / Math.max(totalCards, 1)) * 100)}%` }}
              transition={{ type: 'spring', stiffness: 300, damping: 25 }}
            />
          </div>
        </div>
      </div>

      <div className="relative h-[80vh] max-h-[760px] min-h-[520px] w-full max-w-[420px] [perspective:1400px]">
        <AnimatePresence>
          {activeRating && (
            <motion.div
              className={`pointer-events-none absolute left-1/2 top-5 z-30 -translate-x-1/2 rounded-full bg-white px-4 py-2 text-xs font-black uppercase shadow-xl ${ratingMeta[activeRating].text}`}
              initial={{ opacity: 0, y: -10, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -10 }}
            >
              {ratingMeta[activeRating].label}
            </motion.div>
          )}
        </AnimatePresence>

        <motion.div
          ref={targetRef}
          className="absolute inset-0 cursor-grab touch-pan-y active:cursor-grabbing"
          style={style}
        >
          <motion.article
            className="review-card-frame relative h-full w-full rounded-[28px] shadow-2xl [transform-style:preserve-3d]"
            animate={{ rotateY: isFlipped ? 180 : 0 }}
            transition={{ duration: 0.36, ease: [0.22, 1, 0.36, 1] }}
            onClick={onFlip}
            tabIndex={0}
            role="button"
            aria-label={isFlipped
              ? 'Mặt đáp án của thẻ. Nhấn Space hoặc Enter để lật lại mặt câu hỏi.'
              : 'Mặt câu hỏi của thẻ. Nhấn Space hoặc Enter để lật thẻ xem đáp án.'}
          >
            {(['front', 'back'] as const).map((side) => {
              const sideFlipped = side === 'back';
              const visible = isFlipped === sideFlipped;
              // Mặt sau chưa lật thì không mount ảnh của nó (F4). Ảnh riêng
              // đã nhúng trong HTML thì không hiện lại lần hai.
              const sideHtml = sideFlipped ? backHtml : frontHtml;
              const sideImages = sideFlipped && !hasFlipped
                ? []
                : sideImagesNotInHtml(card, sideFlipped, sideHtml);
              return (
                <div
                  key={side}
                  className={`review-card-face absolute inset-0 flex h-full w-full flex-col overflow-hidden rounded-[28px] border border-zinc-200 bg-white text-zinc-950 [backface-visibility:hidden] dark:border-white/10 dark:bg-[#101113] dark:text-white ${
                    sideFlipped ? '[transform:rotateY(180deg)]' : ''
                  }`}
                  aria-hidden={!visible}
                  inert={!visible}
                >
                  <div className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-200 px-5 py-4 dark:border-white/10">
                    <div>
                      <p className="text-[10px] font-black uppercase tracking-[0.22em] text-zinc-400">{sideFlipped ? 'Đáp án' : 'Câu hỏi'}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        <span>{stateLabelFor(schedule.state)} · S {schedule.stability.toFixed(1)} · D {schedule.difficulty.toFixed(1)}</span>
                        {typeChip && (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                            {typeChip}
                          </span>
                        )}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {/* Chỉ MỘT nút loa cho mỗi mặt thẻ: nút đọc đám mây.
                          Audio nhập kèm từ Anki không còn hiện thành các
                          nút loa phụ (trước đây có tới ba loa cạnh nhau). */}
                      {onSpeak && (
                        <Button
                          type="button"
                          data-no-card-swipe="true"
                          variant="ghost"
                          size="icon"
                          className="h-10 w-10 rounded-xl"
                          tabIndex={visible ? 0 : -1}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSpeak(speakTextForSide(card, sideFlipped));
                          }}
                          aria-label="Đọc thẻ bằng giọng đám mây"
                          title="Đọc bằng giọng đám mây"
                        >
                          <Volume2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </div>

                  <div
                    className="review-card-scroll review-card-html flex-1 overflow-y-auto overflow-x-hidden px-5 py-5 text-center"
                    onClick={handleHtmlClick}
                  >
                    {isOcclusion && occlusion && (
                      <div data-no-card-swipe="true" onClick={(e) => e.stopPropagation()}>
                        <OcclusionCard
                          imageSrc={occlusionImage}
                          rects={occlusion.rects}
                          activeId={occlusion.activeId}
                          revealed={sideFlipped}
                          header={sideFlipped ? undefined : occlusion.header}
                          footer={sideFlipped ? occlusion.footer : undefined}
                          onReveal={sideFlipped ? undefined : onFlip}
                        />
                      </div>
                    )}
                    {!isOcclusion && sideImages.map((src) => (
                      <ReviewImage
                        key={src}
                        src={src}
                        alt={sideFlipped ? 'Đáp án' : 'Câu hỏi'}
                        onZoom={setZoomImage}
                        tabIndex={visible ? 0 : -1}
                      />
                    ))}
                    {/* Audio gốc nhập kèm từ Anki (từ + câu ví dụ của
                        Destination): nút phát riêng, ghi rõ "Audio gốc"
                        để phân biệt với nút loa đọc đám mây ở góc thẻ. */}
                    {(() => {
                      const sideAudio = Array.from(new Set(
                        (sideFlipped ? card.backAudio : card.frontAudio) || [],
                      )).filter(Boolean);
                      if (sideAudio.length === 0) return null;
                      return (
                        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                          {sideAudio.map((src, audioIndex) => (
                            <AudioButton
                              key={`${src.slice(0, 64)}-${audioIndex}`}
                              src={src}
                              size="sm"
                              variant="outline"
                              className="h-10 rounded-full px-3"
                              label={sideAudio.length > 1 ? `Audio gốc ${audioIndex + 1}` : 'Audio gốc'}
                            />
                          ))}
                        </div>
                      );
                    })()}
                    {!sideFlipped && cardHint && (
                      <div className="mt-3 flex justify-center">
                        {hintShown ? (
                          <p className="rounded-full bg-amber-100 px-4 py-2 text-base font-bold tracking-widest text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
                            {cardHint}
                          </p>
                        ) : (
                          <Button
                            type="button"
                            data-no-card-swipe="true"
                            variant="outline"
                            className="h-10 gap-1.5 rounded-full px-4 text-sm font-semibold"
                            tabIndex={visible ? 0 : -1}
                            onClick={(event) => {
                              event.stopPropagation();
                              setHintShown(true);
                            }}
                          >
                            <Lightbulb className="h-4 w-4" />
                            Hiện gợi ý
                          </Button>
                        )}
                      </div>
                    )}
                    <div
                      className="mt-4 text-lg font-semibold leading-8"
                      dangerouslySetInnerHTML={{ __html: isOcclusion ? sideHtml.replace(/<figure>[\s\S]*?<\/figure>|<img\b[^>]*>/gi, '') : sideHtml }}
                    />
                  </div>
                </div>
              );
            })}
          </motion.article>
        </motion.div>
      </div>

      <div className="grid w-full max-w-[420px] grid-cols-4 gap-2 rounded-2xl border border-zinc-200 bg-white/85 p-2 shadow-xl backdrop-blur-xl dark:border-white/10 dark:bg-[#101113]/85">
        {ratingPreviews.map(({ rating, result }, index) => (
          <RatingButton
            key={rating}
            rating={rating}
            preview={formatScheduledDelay(result.scheduledDelay)}
            disabled={busy || !isFlipped}
            shortcut={index + 1}
            onRate={handleRate}
          />
        ))}
      </div>

      <div className="w-full max-w-[420px]">
        <button type="button" onClick={toggleTypeMode}
          className="mb-2 rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-500 dark:border-white/10 dark:text-zinc-400">
          Gõ đáp án: {typeMode ? 'Bật' : 'Tắt'}
        </button>
        {typeMode && !isFlipped && (
          <input value={typed} onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onFlip(); } }}
            placeholder="Gõ đáp án của anh rồi Enter để lật thẻ..."
            className="h-12 w-full rounded-xl border border-zinc-200 bg-white px-4 text-base font-semibold dark:border-white/10 dark:bg-zinc-900" />
        )}
        {typeMode && isFlipped && typed.trim() && (() => {
          const r = checkTypeAnswer(typed, card.back || '');
          return (
            <p className={`rounded-xl px-4 py-3 text-center text-base font-bold ${r.correct ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200' : 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-200'}`}>
              {r.correct ? 'Đúng rồi anh!' : <>Chưa đúng — đáp án: {r.chars.map((c, i) => (
                <span key={i} className={c.ok ? '' : 'underline decoration-2'}>{c.ch}</span>
              ))}</>}
            </p>
          );
        })()}
      </div>

      {isFlipped && (
        <div className="w-full max-w-[420px]">
          <button type="button" onClick={() => setVoiceOpen((v) => !v)}
            className="mb-2 rounded-full border border-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-500 dark:border-white/10 dark:text-zinc-400">
            Luyện phát âm: {voiceOpen ? 'Đóng' : 'Ghi âm so sánh'}
          </button>
          {voiceOpen && (
            <VoiceCompare
              key={card.id}
              originalAudioSrc={(card.backAudio || [])[0] || (card.frontAudio || [])[0] || (card.audioUrls || [])[0]}
              ttsText={speakTextForSide(card, true).replace(/<[^>]*>/g, ' ').trim()}
            />
          )}
        </div>
      )}

      <p className="w-full max-w-[420px] text-center text-[11px] leading-4 text-zinc-400 dark:text-zinc-500">
        Vuốt trái: Quên · Vuốt phải: Dễ · Phím 1–4 để chấm · Space để lật thẻ · U để hoàn tác
      </p>

      {!isFlipped && (
        <button
          type="button"
          className="flex items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white"
          onClick={onFlip}
        >
          <RotateCcw className="h-4 w-4" />
          Lật thẻ
        </button>
      )}

      <AnimatePresence>
        {zoomImage && (
          <motion.div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setZoomImage(null)}
          >
            <motion.img
              src={zoomImage}
              alt=""
              className="max-h-[92vh] max-w-[94vw] rounded-xl object-contain"
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              loading="eager"
              referrerPolicy="no-referrer"
            />
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
});
