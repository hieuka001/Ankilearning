/**
 * Image Occlusion (che ảnh) — lõi hình học + tuần tự hoá, viết sạch từ đầu.
 *
 * Mọi toạ độ đều chuẩn hoá theo tỉ lệ 0..1 so với kích thước ảnh
 * (x, y = góc trên-trái; w, h = chiều rộng/cao), nên vùng che không phụ
 * thuộc độ phân giải hiển thị. Module này không biết gì về Flashcard:
 * nơi tích hợp tự quyết định lưu `serializeOcclusion(...)` vào đâu
 * (vd extraFields) và ảnh nằm ở imageUrl hay trong chính dữ liệu này.
 *
 * Tương thích Anki gốc: trường "Occlusion" của note Image Occlusion chứa
 * các cloze dạng
 *   {{c1::image-occlusion:rect:left=0.1:top=0.2:width=0.3:height=0.1}}
 * (có thể kèm `:oi=1`). parseAnkiOcclusionField đọc cú pháp đó,
 * occlusionToClozeField sinh ngược lại để xuất/import qua lại.
 */

export interface OcclusionRect {
  id: string;
  /** Góc trên-trái, tỉ lệ 0..1 theo chiều rộng ảnh. */
  x: number;
  /** Góc trên-trái, tỉ lệ 0..1 theo chiều cao ảnh. */
  y: number;
  /** Chiều rộng, tỉ lệ 0..1. */
  w: number;
  /** Chiều cao, tỉ lệ 0..1. */
  h: number;
  /**
   * Chỉ số cloze (N trong {{cN::...}}) khi rect đọc từ trường Anki gốc:
   * các rect cùng clozeIndex thuộc cùng một thẻ. Rect tạo trong app
   * không cần field này.
   */
  clozeIndex?: number;
}

export interface OcclusionData {
  /** Ảnh (URL hoặc data URL) nếu lưu kèm; bỏ trống khi ảnh nằm ở field khác của thẻ. */
  image?: string;
  rects: OcclusionRect[];
  /** Rect đang được hỏi của thẻ hiện tại (hide-one). */
  activeId?: string;
  /** Chữ hiện phía trên ảnh khi học (trường Header của Anki). */
  header?: string;
  /** Chữ hiện phía dưới ảnh khi học (trường Footer/Extra của Anki). */
  footer?: string;
}

export type OcclusionHandle = 'nw' | 'ne' | 'sw' | 'se';

/** Kích thước tối thiểu của một vùng che (tỉ lệ theo mỗi chiều ảnh). */
export const OCCLUSION_MIN_SIZE = 0.02;

let idCounter = 0;

export function createOcclusionId(): string {
  idCounter += 1;
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `occ-${random}-${idCounter}`;
}

function finite(value: number, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Đưa rect về trong khung ảnh: lật w/h âm, kẹp kích thước vào
 * [minSize, 1] và vị trí sao cho rect nằm trọn trong [0,1]×[0,1].
 * minSize mặc định 0 (chỉ kẹp thuần tuý, không phóng to rect nhỏ nhập từ Anki).
 */
export function clampRect(rect: OcclusionRect, minSize = 0): OcclusionRect {
  let { x, y, w, h } = rect;
  x = finite(x);
  y = finite(y);
  w = finite(w);
  h = finite(h);
  if (w < 0) {
    x += w;
    w = -w;
  }
  if (h < 0) {
    y += h;
    h = -h;
  }
  const min = clamp(finite(minSize), 0, 1);
  w = clamp(w, min, 1);
  h = clamp(h, min, 1);
  x = clamp(x, 0, 1 - w);
  y = clamp(y, 0, 1 - h);
  return { ...rect, x, y, w, h };
}

/**
 * Rect từ thao tác kéo giữa hai điểm (toạ độ chuẩn hoá, thứ tự bất kỳ).
 * Không ép kích thước tối thiểu — nơi gọi tự bỏ qua nếu w/h quá nhỏ
 * (vd cú chạm không kéo), so với OCCLUSION_MIN_SIZE.
 */
export function rectFromDrag(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  id: string = createOcclusionId(),
): OcclusionRect {
  const left = clamp(Math.min(finite(x1), finite(x2)), 0, 1);
  const top = clamp(Math.min(finite(y1), finite(y2)), 0, 1);
  const right = clamp(Math.max(finite(x1), finite(x2)), 0, 1);
  const bottom = clamp(Math.max(finite(y1), finite(y2)), 0, 1);
  return { id, x: left, y: top, w: right - left, h: bottom - top };
}

/** Di chuyển rect theo delta chuẩn hoá, giữ nguyên kích thước, kẹp trong khung. */
export function moveRect(rect: OcclusionRect, dx: number, dy: number): OcclusionRect {
  const base = clampRect(rect);
  return clampRect({ ...base, x: base.x + finite(dx), y: base.y + finite(dy) });
}

/**
 * Đổi kích thước bằng cách kéo một góc (handle) theo delta chuẩn hoá.
 * Góc đối diện cố định; không lật qua góc đối diện mà dừng ở
 * OCCLUSION_MIN_SIZE, và không vượt ra ngoài khung ảnh.
 */
export function resizeRect(
  rect: OcclusionRect,
  handle: OcclusionHandle,
  dx: number,
  dy: number,
  minSize: number = OCCLUSION_MIN_SIZE,
): OcclusionRect {
  const base = clampRect(rect);
  const min = clamp(finite(minSize, OCCLUSION_MIN_SIZE), 0, 1);
  let left = base.x;
  let top = base.y;
  let right = base.x + base.w;
  let bottom = base.y + base.h;
  const ddx = finite(dx);
  const ddy = finite(dy);

  if (handle === 'nw' || handle === 'sw') {
    left = clamp(left + ddx, 0, right - min);
  } else {
    right = clamp(right + ddx, left + min, 1);
  }
  if (handle === 'nw' || handle === 'ne') {
    top = clamp(top + ddy, 0, bottom - min);
  } else {
    bottom = clamp(bottom + ddy, top + min, 1);
  }
  return { ...base, x: left, y: top, w: right - left, h: bottom - top };
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Tuần tự hoá gọn để lưu vào một field chuỗi (vd extraFields):
 * {"v":1,"i":<image>,"r":[[id,x,y,w,h],...],"a":<activeId>,"h":..,"f":..}
 * Field trống bị bỏ; toạ độ làm tròn 4 chữ số thập phân.
 */
export function serializeOcclusion(data: OcclusionData): string {
  const payload: Record<string, unknown> = { v: 1 };
  if (data.image) payload.i = data.image;
  payload.r = data.rects.map((rect) => {
    const clamped = clampRect(rect);
    return [rect.id, round4(clamped.x), round4(clamped.y), round4(clamped.w), round4(clamped.h)];
  });
  if (data.activeId) payload.a = data.activeId;
  if (data.header) payload.h = data.header;
  if (data.footer) payload.f = data.footer;
  return JSON.stringify(payload);
}

function sanitizeRects(rawRects: unknown[]): OcclusionRect[] {
  const rects: OcclusionRect[] = [];
  const seenIds = new Set<string>();
  for (const raw of rawRects) {
    let candidate: Partial<OcclusionRect> | null = null;
    if (Array.isArray(raw)) {
      // Dạng gọn [id, x, y, w, h] của serializeOcclusion.
      const [id, x, y, w, h] = raw as unknown[];
      candidate = {
        id: typeof id === 'string' ? id : undefined,
        x: x as number,
        y: y as number,
        w: w as number,
        h: h as number,
      };
    } else if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      candidate = {
        id: typeof obj.id === 'string' ? obj.id : undefined,
        x: obj.x as number,
        y: obj.y as number,
        w: obj.w as number,
        h: obj.h as number,
        clozeIndex:
          typeof obj.clozeIndex === 'number' && obj.clozeIndex > 0
            ? Math.floor(obj.clozeIndex)
            : undefined,
      };
    }
    if (!candidate) continue;
    const { x, y, w, h } = candidate;
    if (![x, y, w, h].every((value) => typeof value === 'number' && Number.isFinite(value))) {
      continue;
    }
    const clamped = clampRect({
      id: candidate.id && !seenIds.has(candidate.id) ? candidate.id : createOcclusionId(),
      x: x as number,
      y: y as number,
      w: w as number,
      h: h as number,
      ...(candidate.clozeIndex ? { clozeIndex: candidate.clozeIndex } : {}),
    });
    if (clamped.w <= 0 || clamped.h <= 0) continue;
    seenIds.add(clamped.id);
    rects.push(clamped);
  }
  return rects;
}

/**
 * Đọc dữ liệu occlusion đã lưu. Chịu lỗi tối đa, trả null khi không
 * nhận ra được gì:
 * - JSON gọn của serializeOcclusion;
 * - JSON "dài" {image, rects:[{id,x,y,w,h}], activeId, header, footer};
 * - chuỗi cloze Anki gốc {{c1::image-occlusion:rect:...}} (không có ảnh).
 * Rect hỏng (thiếu số, kích thước ≤ 0) bị bỏ, rect còn lại được kẹp
 * vào khung và cấp id nếu thiếu/trùng.
 */
export function parseOcclusion(raw: string | null | undefined): OcclusionData | null {
  if (!raw || typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    const rawRects = Array.isArray(obj.r) ? obj.r : Array.isArray(obj.rects) ? obj.rects : null;
    if (rawRects) {
      const rects = sanitizeRects(rawRects);
      const image =
        typeof obj.i === 'string' ? obj.i : typeof obj.image === 'string' ? obj.image : undefined;
      const activeId =
        typeof obj.a === 'string' ? obj.a : typeof obj.activeId === 'string' ? obj.activeId : undefined;
      const header =
        typeof obj.h === 'string' ? obj.h : typeof obj.header === 'string' ? obj.header : undefined;
      const footer =
        typeof obj.f === 'string' ? obj.f : typeof obj.footer === 'string' ? obj.footer : undefined;
      return {
        ...(image ? { image } : {}),
        rects,
        ...(activeId && rects.some((rect) => rect.id === activeId) ? { activeId } : {}),
        ...(header ? { header } : {}),
        ...(footer ? { footer } : {}),
      };
    }
  }
  if (Array.isArray(parsed)) {
    return { rects: sanitizeRects(parsed) };
  }

  const ankiRects = parseAnkiOcclusionField(text);
  if (ankiRects.length > 0) return { rects: ankiRects };
  return null;
}

const ANKI_OCCLUSION_PATTERN =
  /\{\{\s*c(\d+)\s*::\s*image-occlusion\s*:\s*(rect|ellipse)\s*:([^}]*)\}\}/gi;

function parseShapeParams(raw: string): Map<string, number> {
  const params = new Map<string, number>();
  for (const part of raw.split(':')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    const value = Number.parseFloat(part.slice(eq + 1).trim());
    if (key && Number.isFinite(value)) params.set(key, value);
  }
  return params;
}

/**
 * Đọc các rect từ trường Occlusion của Anki gốc, vd:
 *   {{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.1:oi=1}}
 * Thứ tự tham số bất kỳ, `:oi=1` (và tham số lạ) bị bỏ qua; hình ellipse
 * (cx/cy/rx/ry) được quy về hình chữ nhật bao quanh. Cloze hỏng hoặc
 * thiếu tham số bị bỏ qua chứ không làm hỏng cả trường. Mỗi rect mang
 * clozeIndex = N của {{cN::...}} và id xác định "c<N>-<thứ tự>".
 */
export function parseAnkiOcclusionField(text: string): OcclusionRect[] {
  if (!text) return [];
  const rects: OcclusionRect[] = [];
  const perClozeCount = new Map<number, number>();
  for (const match of text.matchAll(ANKI_OCCLUSION_PATTERN)) {
    const clozeIndex = Number.parseInt(match[1], 10);
    const shape = match[2].toLowerCase();
    const params = parseShapeParams(match[3]);
    let rect: OcclusionRect | null = null;
    const nth = (perClozeCount.get(clozeIndex) ?? 0) + 1;
    const id = `c${clozeIndex}-${nth}`;
    if (shape === 'rect') {
      const left = params.get('left');
      const top = params.get('top');
      const width = params.get('width');
      const height = params.get('height');
      if (left !== undefined && top !== undefined && width !== undefined && height !== undefined) {
        rect = { id, x: left, y: top, w: width, h: height, clozeIndex };
      }
    } else {
      const cx = params.get('cx');
      const cy = params.get('cy');
      const rx = params.get('rx');
      const ry = params.get('ry');
      if (cx !== undefined && cy !== undefined && rx !== undefined && ry !== undefined) {
        rect = { id, x: cx - rx, y: cy - ry, w: rx * 2, h: ry * 2, clozeIndex };
      }
    }
    if (!rect) continue;
    const clamped = clampRect(rect);
    if (clamped.w <= 0 || clamped.h <= 0) continue;
    perClozeCount.set(clozeIndex, nth);
    rects.push(clamped);
  }
  return rects;
}

function formatCoord(value: number): string {
  // Kiểu Anki: tối đa 4 chữ số thập phân, bỏ số 0 thừa (0.1 chứ không 0.1000).
  return String(round4(clamp(finite(value), 0, 1)));
}

function rectToAnkiCloze(rect: OcclusionRect, clozeIndex: number): string {
  const clamped = clampRect(rect);
  return (
    `{{c${clozeIndex}::image-occlusion:rect:` +
    `left=${formatCoord(clamped.x)}:top=${formatCoord(clamped.y)}:` +
    `width=${formatCoord(clamped.w)}:height=${formatCoord(clamped.h)}}}`
  );
}

/**
 * Sinh trường Occlusion cú pháp Anki gốc từ dữ liệu trong app.
 * - Có activeId khớp một rect: rect đó là c1 (thẻ đang hỏi), các rect
 *   còn lại đánh số c2.. theo thứ tự gốc — tiện sinh clozeText cho
 *   từng thẻ vật lý với clozeIndex = 1.
 * - Không có activeId: giữ nhóm clozeIndex sẵn có của rect (dữ liệu
 *   nhập từ Anki); rect không có clozeIndex được đánh số nối tiếp
 *   theo thứ tự, mỗi rect một thẻ.
 * Trả về chuỗi rỗng khi không có rect nào.
 */
export function occlusionToClozeField(data: OcclusionData): string {
  const { rects, activeId } = data;
  if (rects.length === 0) return '';

  const active = activeId ? rects.find((rect) => rect.id === activeId) : undefined;
  if (active) {
    const ordered = [active, ...rects.filter((rect) => rect.id !== active.id)];
    return ordered.map((rect, index) => rectToAnkiCloze(rect, index + 1)).join(' ');
  }

  // Rect chưa có nhóm nhận số nối tiếp sau nhóm lớn nhất đã có, tránh trùng cN.
  let nextIndex = rects.reduce(
    (max, rect) => Math.max(max, rect.clozeIndex && rect.clozeIndex > 0 ? Math.floor(rect.clozeIndex) : 0),
    0,
  );
  return rects
    .map((rect) => {
      const clozeIndex =
        rect.clozeIndex && rect.clozeIndex > 0 ? Math.floor(rect.clozeIndex) : ++nextIndex;
      return rectToAnkiCloze(rect, clozeIndex);
    })
    .join(' ');
}

/**
 * Ước lượng dung lượng (byte UTF-8) của dữ liệu khi lưu dạng chuỗi gọn —
 * dùng để kiểm tra giới hạn document trước khi ghi. Nếu image là data
 * URL thì phần base64 của nó đã nằm trong chuỗi và được tính luôn.
 */
export function estimateOcclusionBytes(data: OcclusionData): number {
  return new TextEncoder().encode(serializeOcclusion(data)).length;
}
