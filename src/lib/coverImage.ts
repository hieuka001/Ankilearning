/**
 * Ảnh bìa tự tải lên cho bộ thẻ.
 *
 * Firebase Storage chưa bật (Spark, chưa nâng Blaze — user quyết "để sau")
 * nên ảnh bìa được lưu dạng data URL đã nén ngay trong document deck trên
 * Firestore, đồng bộ được đa thiết bị mà không cần Storage.
 *
 * An toàn kích thước: Firestore giới hạn 1MB/document. Ảnh gốc được
 * downscale (cạnh dài tối đa 800px) và mã hoá JPEG với chất lượng giảm dần
 * cho tới khi data URL ≤ 150KB; nếu vẫn vượt thì từ chối thay vì ghi một
 * document phình to. Không bao giờ lưu base64 gốc chưa nén.
 */

import { getCategoryArt } from './categoryArt';

/** Giới hạn độ dài data URL sau nén (150 KiB) — giữ document deck xa ngưỡng 1MB. */
export const COVER_IMAGE_MAX_DATA_URL_LENGTH = 150 * 1024;

/** Cạnh dài nhất sau khi downscale (bước đầu). */
export const COVER_IMAGE_MAX_DIMENSION = 800;

/** Chất lượng JPEG thử theo thứ tự cho tới khi vừa giới hạn. */
export const COVER_IMAGE_QUALITIES = [0.85, 0.7, 0.55] as const;

/** Các cạnh dài thử tiếp khi giảm chất lượng vẫn chưa đủ nhỏ. */
export const COVER_IMAGE_DIMENSIONS = [800, 640, 480] as const;

export interface CoverSize {
  width: number;
  height: number;
}

/**
 * Tính kích thước sau downscale, giữ đúng tỉ lệ, không phóng to ảnh vốn
 * đã nhỏ hơn giới hạn. Hàm thuần — test được không cần canvas.
 */
export function computeCoverSize(
  naturalWidth: number,
  naturalHeight: number,
  maxDimension: number = COVER_IMAGE_MAX_DIMENSION,
): CoverSize {
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: 0, height: 0 };
  }
  const scale = Math.min(1, maxDimension / Math.max(naturalWidth, naturalHeight));
  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

export interface CoverEncodeStep extends CoverSize {
  quality: number;
}

/**
 * Danh sách các lần thử nén theo thứ tự: giảm chất lượng trước, rồi mới
 * giảm kích thước (ảnh to giảm chất lượng vẫn giữ độ nét hơn ảnh nhỏ).
 * Các bước trùng kích thước + chất lượng được loại bỏ (ảnh nhỏ).
 */
export function coverEncodePlan(naturalWidth: number, naturalHeight: number): CoverEncodeStep[] {
  const seen = new Set<string>();
  const plan: CoverEncodeStep[] = [];
  for (const dimension of COVER_IMAGE_DIMENSIONS) {
    const { width, height } = computeCoverSize(naturalWidth, naturalHeight, dimension);
    for (const quality of COVER_IMAGE_QUALITIES) {
      const key = `${width}x${height}@${quality}`;
      if (seen.has(key)) continue;
      seen.add(key);
      plan.push({ width, height, quality });
    }
  }
  return plan;
}

/** Chỉ chấp nhận data URL ảnh — mọi giá trị khác đều fallback về ảnh danh mục. */
export function isValidCoverImage(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('data:image/');
}

/**
 * Ảnh bìa hiển thị của một bộ thẻ: ảnh tự tải lên nếu hợp lệ,
 * không thì ảnh bìa theo danh mục như cũ.
 */
export function resolveCoverImage(deck: {
  coverImage?: string | null;
  category?: string | null;
}): string {
  return isValidCoverImage(deck.coverImage) ? deck.coverImage : getCategoryArt(deck.category);
}

export type CoverCompressReason = 'not-image' | 'too-large' | 'unsupported';

/**
 * Kết quả nén ảnh bìa. Dạng interface phẳng (không dùng discriminated
 * union) vì tsconfig của dự án không bật `strict`, mà thu hẹp union theo
 * nhánh `else` cần `strictNullChecks` nên tsc sẽ báo lỗi ở call-site.
 */
export interface CoverCompressResult {
  ok: boolean;
  /** Data URL JPEG đã nén — chỉ có khi ok === true. */
  dataUrl?: string;
  /** Lý do thất bại — chỉ có khi ok === false. */
  reason?: CoverCompressReason;
}

export const COVER_COMPRESS_ERRORS: Record<CoverCompressReason, string> = {
  'not-image': 'Vui lòng chọn một file hình ảnh.',
  'too-large': 'Ảnh quá lớn, không nén được dưới 150KB — hãy chọn ảnh khác.',
  unsupported: 'Không đọc được ảnh này trên trình duyệt của bạn — hãy thử ảnh khác.',
};

/**
 * Nén ảnh bìa client-side: downscale + JPEG, thử dần theo coverEncodePlan
 * cho tới khi data URL ≤ 150KB. Chỉ chạy trên trình duyệt (canvas).
 */
export async function compressCoverImage(file: File): Promise<CoverCompressResult> {
  if (!file.type.startsWith('image/')) {
    return { ok: false, reason: 'not-image' };
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { ok: false, reason: 'unsupported' };
  }
  try {
    for (const step of coverEncodePlan(bitmap.width, bitmap.height)) {
      const canvas = document.createElement('canvas');
      canvas.width = step.width;
      canvas.height = step.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return { ok: false, reason: 'unsupported' };
      ctx.drawImage(bitmap, 0, 0, step.width, step.height);
      const dataUrl = canvas.toDataURL('image/jpeg', step.quality);
      if (dataUrl.length <= COVER_IMAGE_MAX_DATA_URL_LENGTH) {
        return { ok: true, dataUrl };
      }
    }
    return { ok: false, reason: 'too-large' };
  } finally {
    bitmap.close();
  }
}
