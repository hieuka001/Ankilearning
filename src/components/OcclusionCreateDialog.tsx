import { useRef, useState } from 'react';
import { ImagePlus, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import OcclusionEditor from './OcclusionEditor';
import type { OcclusionRect } from '../lib/occlusion';

export interface OcclusionCreatePayload {
  image: string;
  rects: OcclusionRect[];
  header: string;
  footer: string;
  /** 'each': mỗi vùng một thẻ (che một đoán một); 'all': một thẻ che tất cả. */
  mode: 'each' | 'all';
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreate: (payload: OcclusionCreatePayload) => Promise<void> | void;
  /** Ảnh có sẵn (từ thẻ đang xem) — bỏ trống thì người dùng tải ảnh lên. */
  initialImage?: string;
}

/** Nén ảnh che xuống ≤600KB, cạnh dài ≤1600px — vừa ngân sách thẻ 900KB. */
async function compressOcclusionImage(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    for (const maxDim of [1600, 1280, 1024, 800, 640]) {
      const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.7, 0.55, 0.4]) {
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        if (dataUrl.length <= 600 * 1024) return dataUrl;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}

export default function OcclusionCreateDialog({ open, onClose, onCreate, initialImage }: Props) {
  const [image, setImage] = useState(initialImage || '');
  const [rects, setRects] = useState<OcclusionRect[]>([]);
  const [header, setHeader] = useState('');
  const [footer, setFooter] = useState('');
  const [mode, setMode] = useState<'each' | 'all'>('each');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    const dataUrl = await compressOcclusionImage(file);
    setBusy(false);
    if (!dataUrl) {
      toast.error('Không đọc/nén được ảnh này — anh chọn ảnh khác giúp em.');
      return;
    }
    setImage(dataUrl);
    setRects([]);
  };

  const submit = async () => {
    if (!image || rects.length === 0) return;
    setBusy(true);
    try {
      await onCreate({ image, rects, header: header.trim(), footer: footer.trim(), mode });
      onClose();
      setRects([]);
      setHeader('');
      setFooter('');
      if (!initialImage) setImage('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto rounded-3xl">
        <DialogHeader>
          <DialogTitle>Tạo thẻ che ảnh</DialogTitle>
          <DialogDescription>
            Kéo trên ảnh để vẽ vùng che. Khi học, vùng đang hỏi tô đỏ, lật thẻ mới hiện đáp án.
          </DialogDescription>
        </DialogHeader>

        {!image ? (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex min-h-40 w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-zinc-300 text-zinc-500 dark:border-white/15 dark:text-zinc-400"
          >
            {busy ? <Loader2 className="h-8 w-8 animate-spin" /> : <ImagePlus className="h-8 w-8" />}
            <span className="text-sm font-bold">Chọn ảnh từ máy</span>
          </button>
        ) : (
          <OcclusionEditor key={image.slice(0, 64)} imageSrc={image} onChange={setRects} />
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void pickImage(e.target.files?.[0])}
        />
        {image && (
          <Button type="button" variant="outline" className="h-11 rounded-xl" onClick={() => fileRef.current?.click()}>
            Đổi ảnh khác
          </Button>
        )}

        <div className="space-y-3">
          <Input value={header} onChange={(e) => setHeader(e.target.value)} placeholder="Tiêu đề trên ảnh (tuỳ chọn)" className="h-11 rounded-xl" />
          <Input value={footer} onChange={(e) => setFooter(e.target.value)} placeholder="Ghi chú dưới ảnh / đáp án phụ (tuỳ chọn)" className="h-11 rounded-xl" />
          <div className="grid grid-cols-2 gap-2">
            {([
              ['each', 'Mỗi vùng một thẻ'],
              ['all', 'Gộp một thẻ'],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setMode(value)}
                className={`min-h-11 rounded-xl px-3 text-sm font-bold ${mode === value ? 'bg-emerald-600 text-white' : 'bg-zinc-100 text-zinc-600 dark:bg-white/5 dark:text-zinc-300'}`}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="text-xs text-zinc-500">
            {rects.length === 0
              ? 'Chưa có vùng che nào — kéo trên ảnh để vẽ.'
              : mode === 'each'
                ? `Sẽ tạo ${rects.length} thẻ, mỗi thẻ hỏi một vùng.`
                : 'Sẽ tạo 1 thẻ che tất cả các vùng.'}
          </p>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" className="h-11 rounded-xl" onClick={onClose}>Huỷ</Button>
          <Button
            type="button"
            className="h-11 rounded-xl bg-emerald-600 font-bold hover:bg-emerald-700"
            disabled={!image || rects.length === 0 || busy}
            onClick={() => void submit()}
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Tạo thẻ che ảnh
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
