import { useState, useRef, useEffect } from 'react';
import { collection, addDoc, serverTimestamp } from 'firebase/firestore';
import { db, auth } from '../firebase';
import { User } from 'firebase/auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import {
  ArrowLeft,
  Save,
  Plus,
  Trash2,
  Sparkles,
  Loader2,
  Link as LinkIcon,
  Image as ImageIcon,
  Globe,
  FileText,
  Upload,
  X
} from 'lucide-react';
import { useNavigate, Link } from 'react-router-dom';
import { toast } from 'sonner';
import { generateFlashcardsFromText } from '../services/aiService';
import { playSound } from '../lib/sounds';
import CardTypeFields from '../components/CardTypeFields';
import {
  buildNoteCards,
  countBuiltCards,
  isNoteDraftComplete,
  isNoteDraftTouched,
  type NoteCardType,
  type NoteDraft,
} from '../lib/noteCards';
import { validateClozeText } from '../review/cloze';
import { useSettings } from '../contexts/SettingsContext';
import { createInitialCardSchedule } from '../lib/spacedRepetition';
import { CATEGORY_PRESETS, getCategoryArt } from '../lib/categoryArt';
import { compressCoverImage, COVER_COMPRESS_ERRORS } from '../lib/coverImage';
import { extractTextFromDocument } from '../lib/documentText';

// pdfjs/mammoth được nạp lười bên trong lib trích xuất tài liệu
// (src/lib/documentText.ts) nên không cần import gì thêm tại đây.

const EMPTY_CARDS_MESSAGE = 'AI không tạo được thẻ nào từ nội dung này — thử rút gọn/chia nhỏ tài liệu hoặc kiểm tra lại nội dung.';

import { UserProfile } from '../types';

interface CreateDeckProps {
  user: User | null;
  profile: UserProfile | null;
}

export default function CreateDeck({ user, profile }: CreateDeckProps) {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [cards, setCards] = useState<{ front: string, back: string, imageUrl?: string, cardType?: NoteCardType, clozeText?: string }[]>([{ front: '', back: '' }]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [aiText, setAiText] = useState('');
  const [aiImage, setAiImage] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isProcessingPdf, setIsProcessingPdf] = useState(false);
  const [isPublic, setIsPublic] = useState(false);
  const [color, setColor] = useState('#059669');
  const [tags, setTags] = useState('');
  const [coverImage, setCoverImage] = useState<string | null>(null);
  const [isCompressingCover, setIsCompressingCover] = useState(false);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  // Nháp đang soạn (tên/mô tả/danh sách thẻ...): tự lưu vào localStorage để
  // không mất khi chuyển trang, khôi phục khi mở lại, xoá sau khi lưu thành
  // công. Không lưu ảnh dạng data URL hay dữ liệu nhạy cảm.
  const draftKey = `draft:${user?.uid || 'guest'}:create-deck`;
  const draftLoadedRef = useRef(false);

  useEffect(() => {
    if (draftLoadedRef.current) return;
    draftLoadedRef.current = true;
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed?.name === 'string' && parsed.name) setName(parsed.name);
      if (typeof parsed?.description === 'string' && parsed.description) setDescription(parsed.description);
      if (typeof parsed?.category === 'string' && parsed.category) setCategory(parsed.category);
      if (typeof parsed?.tags === 'string' && parsed.tags) setTags(parsed.tags);
      if (typeof parsed?.color === 'string' && parsed.color) setColor(parsed.color);
      if (typeof parsed?.isPublic === 'boolean') setIsPublic(parsed.isPublic);
      if (typeof parsed?.aiText === 'string' && parsed.aiText) setAiText(parsed.aiText);
      if (Array.isArray(parsed?.cards) && parsed.cards.length > 0) {
        setCards(parsed.cards.map((card: any) => ({
          front: typeof card?.front === 'string' ? card.front : '',
          back: typeof card?.back === 'string' ? card.back : '',
          imageUrl: typeof card?.imageUrl === 'string' ? card.imageUrl : undefined,
          cardType: card?.cardType === 'reversed' || card?.cardType === 'cloze' ? card.cardType : 'basic',
          clozeText: typeof card?.clozeText === 'string' ? card.clozeText : '',
        })));
      }
    } catch {
      // Nháp lỗi/không đọc được — bỏ qua, trang vẫn dùng bình thường.
    }
  }, [draftKey]);

  useEffect(() => {
    if (!draftLoadedRef.current) return;
    const timer = window.setTimeout(() => {
      try {
        const hasContent = name || description || category || tags || aiText
          || cards.some(card => card.front || card.back || card.imageUrl || card.clozeText);
        if (hasContent) {
          localStorage.setItem(draftKey, JSON.stringify({ name, description, category, tags, color, isPublic, aiText, cards }));
        } else {
          localStorage.removeItem(draftKey);
        }
      } catch {
        // Storage đầy/bị chặn — mất nháp nhưng không ảnh hưởng luồng chính.
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [draftKey, name, description, category, tags, color, isPublic, aiText, cards]);

  const addCard = () => {
    setCards([...cards, { front: '', back: '', cardType: 'basic', clozeText: '' }]);
  };

  const removeCard = (index: number) => {
    setCards(cards.filter((_, i) => i !== index));
  };

  const updateCard = (index: number, field: 'front' | 'back' | 'imageUrl', value: string) => {
    const newCards = [...cards];
    newCards[index][field] = value;
    setCards(newCards);
  };

  /** Cập nhật phần nội dung chữ của một ghi chú (loại thẻ/front/back/clozeText). */
  const updateCardDraft = (index: number, draft: NoteDraft) => {
    const newCards = [...cards];
    newCards[index] = { ...newCards[index], ...draft };
    setCards(newCards);
  };

  const toDraft = (card: { front: string; back: string; cardType?: NoteCardType; clozeText?: string }): NoteDraft => ({
    cardType: card.cardType || 'basic',
    front: card.front,
    back: card.back,
    clozeText: card.clozeText || '',
  });

  const handleGenerateAI = async () => {
    if (!aiText.trim()) {
      toast.error("Vui lòng nhập nội dung để AI tạo thẻ.");
      return;
    }

    setIsGenerating(true);
    try {
      const generated = await generateFlashcardsFromText(
        aiText, 
        5, 
        "", 
        { geminiApiKey: profile?.settings?.geminiApiKey || profile?.settings?.aiApiKey },
        aiImage || undefined
      );
      if (generated && generated.length > 0) {
        setCards([...cards.filter(c => c.front || c.back || c.clozeText), ...generated]);
        toast.success(`Đã tạo ${generated.length} thẻ từ AI!`);
        setAiText('');
        setAiImage(null);
      } else {
        toast.warning(EMPTY_CARDS_MESSAGE);
      }
    } catch (error: any) {
      console.error(error);
      toast.error(error?.message || "Lỗi khi gọi AI.");
    } finally {
      setIsGenerating(false);
    }
  };

  const handleImportFromUrl = async () => {
    const input = document.getElementById('urlInput') as HTMLInputElement;
    const url = input.value.trim();
    if (!url) {
      toast.error("Vui lòng nhập URL.");
      return;
    }

    setIsGenerating(true);
    const toastId = toast.loading("Đang tải dữ liệu từ URL...");
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Không thể tải dữ liệu từ URL này.");
      
      const contentType = response.headers.get('content-type');
      
      // If it's an image, add as a single card
      if (contentType?.startsWith('image/')) {
        setCards([...cards.filter(c => c.front || c.back || c.clozeText), { front: 'Hình ảnh mới', back: 'Xem hình ảnh', imageUrl: url }]);
        toast.success("Đã thêm thẻ hình ảnh!");
      } else {
        // Try to parse as JSON for multiple cards
        let data: any;
        try {
          data = JSON.parse(await response.text());
        } catch {
          toast.error("Nội dung tải về không phải JSON hợp lệ — không đọc được danh sách thẻ. Hãy kiểm tra lại URL (nên là link 'Raw').");
          return;
        }
        if (Array.isArray(data)) {
          const newCards = data.map((item: any) => ({
            front: item.front || item.question || '',
            back: item.back || item.answer || '',
            imageUrl: item.imageUrl || item.image || ''
          })).filter(c => c.front && c.back);

          if (newCards.length > 0) {
            setCards([...cards.filter(c => c.front || c.back || c.clozeText), ...newCards]);
            toast.success(`Đã nhập thành công ${newCards.length} thẻ!`);
          } else {
            toast.error("Không tìm thấy thẻ hợp lệ nào trong JSON — mỗi thẻ cần có đủ mặt trước (front/question) và mặt sau (back/answer).");
          }
        } else {
          toast.error("URL không trả về danh sách thẻ hợp lệ (JSON Array).");
        }
      }
      input.value = '';
    } catch (error: any) {
      console.error(error);
      toast.error(error?.message?.startsWith('Không thể tải')
        ? error.message
        : "Lỗi khi tải dữ liệu. Đảm bảo URL là link 'Raw' và cho phép truy cập (CORS).");
    } finally {
      setIsGenerating(false);
      toast.dismiss(toastId);
    }
  };

  const handleAIImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        setAiImage(event.target?.result as string);
        toast.success("Đã tải hình ảnh. Nhấn 'Tạo thẻ bằng AI' để phân tích.");
      };
      reader.readAsDataURL(file);
    }
  };

  /** Ảnh bìa tự tải lên: nén client-side (≤150KB) rồi lưu cùng bộ thẻ. */
  const handleCoverFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsCompressingCover(true);
    try {
      const result = await compressCoverImage(file);
      if (result.ok && result.dataUrl) {
        setCoverImage(result.dataUrl);
        toast.success('Đã tải ảnh bìa lên.');
      } else {
        toast.error(COVER_COMPRESS_ERRORS[result.reason ?? 'unsupported']);
      }
    } finally {
      setIsCompressingCover(false);
    }
  };

  const handleDocumentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsProcessingPdf(true);
    const toastId = toast.loading('Đang trích xuất nội dung từ file...');
    try {
      const result = await extractTextFromDocument(file, {
        onPdfProgress: (read, total) =>
          toast.loading(`Đang xử lý PDF: ${read}/${total} trang...`, { id: toastId }),
      });
      setAiText(prev => (prev ? prev + '\n\n' : '') + result.text);
      if (result.kind === 'pdf') {
        toast.success(`Đã thêm ${result.pagesRead}/${result.totalPages} trang PDF vào nội dung AI!`, { id: toastId });
        if ((result.totalPages ?? 0) > (result.pagesRead ?? 0)) {
          toast.warning(`PDF có ${result.totalPages} trang — chỉ trích xuất ${result.pagesRead} trang đầu tiên. Hãy tách file nếu cần nội dung các trang sau.`);
        }
      } else {
        toast.success('Đã thêm nội dung từ file vào nội dung AI!', { id: toastId });
      }
      if (result.truncated) {
        toast.warning('Nội dung quá dài nên đã được cắt bớt — hãy chia nhỏ tài liệu nếu cần tạo thẻ từ phần còn lại.');
      }
    } catch (error: any) {
      console.error(error);
      toast.error(error?.message || 'Không đọc được file. Vui lòng thử lại với file khác.', { id: toastId });
    } finally {
      setIsProcessingPdf(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error("Vui lòng nhập tên bộ thẻ.");
      return;
    }

    // Ghi chú cloze đang soạn dở (có nội dung nhưng cú pháp chưa hợp lệ):
    // báo lỗi cụ thể thay vì âm thầm bỏ qua khi lưu.
    for (const card of cards) {
      const draft = toDraft(card);
      if (draft.cardType === 'cloze' && isNoteDraftTouched(draft) && !isNoteDraftComplete(draft)) {
        toast.error(validateClozeText(draft.clozeText)[0] || 'Văn bản cloze chưa hợp lệ.');
        return;
      }
    }

    const completeEntries = cards
      .map(card => ({ draft: toDraft(card), imageUrl: card.imageUrl }))
      .filter(entry => isNoteDraftComplete(entry.draft));
    if (completeEntries.length === 0) {
      toast.error('Vui lòng thêm ít nhất một thẻ hoàn chỉnh.');
      return;
    }

    // Mở rộng ghi chú thành thẻ vật lý theo hợp đồng loại thẻ:
    // đảo ngược → 2 thẻ cùng noteId, cloze → 1 thẻ cho mỗi chỉ số cloze.
    const physicalCards = completeEntries.flatMap(entry =>
      buildNoteCards(entry.draft).map(built => ({ ...built, imageUrl: entry.imageUrl || '' })),
    );

    const toastId = toast.loading("Đang lưu bộ thẻ...");
    setIsSubmitting(true);
    try {
      if (!user) {
        toast.dismiss(toastId);
        return;
      }

      // Create Deck
      const deckRef = await addDoc(collection(db, 'decks'), {
        ownerId: user.uid,
        authorName: profile?.displayName || 'Ẩn danh',
        name,
        description,
        category: category || 'Chung',
        cardCount: physicalCards.length,
        createdAt: new Date().toISOString(),
        isPublic,
        color,
        // Firestore không nhận undefined — chỉ ghi khi có ảnh tự tải lên.
        ...(coverImage ? { coverImage } : {}),
        tags: tags.split(',').map(tag => tag.trim()).filter(tag => tag !== '')
      });

      // Create Cards (thẻ vật lý đã mở rộng từ các ghi chú)
      const cardsBatch = physicalCards.map(card =>
        addDoc(collection(db, `decks/${deckRef.id}/cards`), {
          deckId: deckRef.id,
          ownerId: user.uid,
          front: card.front,
          back: card.back,
          imageUrl: card.imageUrl,
          type: card.type,
          cardType: card.cardType,
          // Firestore không nhận giá trị undefined — chỉ ghi khi có.
          ...(card.noteId ? { noteId: card.noteId } : {}),
          ...(card.clozeText ? { clozeText: card.clozeText } : {}),
          ...(card.clozeIndex !== undefined ? { clozeIndex: card.clozeIndex } : {}),
          tags: [],
          ...createInitialCardSchedule(),
          createdAt: new Date().toISOString()
        })
      );

      await Promise.all(cardsBatch);

      toast.dismiss(toastId);
      playSound('success', settings.volume);
      toast.success("Đã tạo bộ thẻ thành công!");
      // Lưu thành công → dọn nháp đang soạn.
      try { localStorage.removeItem(draftKey); } catch { /* bỏ qua */ }
      navigate('/decks');
    } catch (error) {
      toast.dismiss(toastId);
      toast.error("Lỗi khi lưu bộ thẻ.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-10 pb-32 animate-in fade-in slide-in-from-right-8 duration-700 font-sans">
      <header className="flex items-center gap-6 border-b border-zinc-200 dark:border-white/5 pb-8">
        <Link to="/decks">
          <Button variant="ghost" size="icon" className="rounded-2xl hover:bg-zinc-100 dark:hover:bg-white/5 h-12 w-12">
            <ArrowLeft className="w-6 h-6" />
          </Button>
        </Link>
        <div>
          <h1 className="text-5xl font-extrabold text-zinc-900 dark:text-white tracking-tighter">Tạo bộ thẻ mới</h1>
          <p className="text-zinc-500 dark:text-zinc-400 font-medium mt-1">Xây dựng thư viện kiến thức cá nhân của bạn.</p>
        </div>
      </header>

      <form onSubmit={handleSubmit} className="space-y-10">
        <Card className="border border-zinc-200 dark:border-white/5 shadow-2xl overflow-hidden bg-white dark:bg-[#0C0D0E] rounded-3xl">
          <CardHeader className="p-8 pb-4 border-b border-zinc-100 dark:border-white/5 bg-zinc-50/50 dark:bg-white/5">
            <CardTitle className="text-xl font-extrabold tracking-tight">Thông tin bộ thẻ</CardTitle>
            <CardDescription className="text-[10px] font-extrabold uppercase tracking-widest text-zinc-400">Thông tin chung</CardDescription>
          </CardHeader>
          <CardContent className="p-8 space-y-8">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div className="space-y-3">
                <label className="text-[10px] font-extrabold text-zinc-400 uppercase tracking-[0.2em]">Tên bộ thẻ *</label>
                <Input 
                  placeholder="Ví dụ: Tiếng Anh giao tiếp" 
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-12 px-5 rounded-2xl border-zinc-200 dark:border-white/10 dark:bg-white/5 dark:text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium"
                />
              </div>
              <div className="space-y-3">
                <label className="text-[10px] font-extrabold text-zinc-400 uppercase tracking-[0.2em]">Chủ đề</label>
                <Input 
                  placeholder="Ví dụ: Ngôn ngữ, Khoa học..." 
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="h-12 px-5 rounded-2xl border-zinc-200 dark:border-white/10 dark:bg-white/5 dark:text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium"
                />
              </div>
              <div className="space-y-3">
                <label className="text-[10px] font-extrabold text-zinc-400 uppercase tracking-[0.2em]">Tags (Phân tách bằng dấu phẩy)</label>
                <Input 
                  placeholder="ngoại, tim mạch, tiêu hóa..." 
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  className="h-12 px-5 rounded-2xl border-zinc-200 dark:border-white/10 dark:bg-white/5 dark:text-white focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all font-medium"
                />
              </div>
            </div>
            <div className="space-y-3">
              <label className="text-[10px] font-extrabold text-zinc-400 uppercase tracking-[0.2em]">Chọn nhanh danh mục</label>
              <div className="flex flex-wrap gap-2">
                {CATEGORY_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setCategory(preset.label)}
                    className={`rounded-full px-4 py-2 text-xs font-bold transition-all ${
                      category === preset.label
                        ? 'bg-primary text-white shadow-lg shadow-primary/25'
                        : 'bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-white/5 dark:text-zinc-300 dark:hover:bg-white/10'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="relative overflow-hidden rounded-2xl border border-zinc-200 dark:border-white/10">
                <img
                  src={coverImage || getCategoryArt(category)}
                  alt="Xem trước ảnh bìa"
                  loading="lazy"
                  decoding="async"
                  className="h-32 w-full object-cover"
                />
                <span className="absolute bottom-3 left-4 rounded-lg bg-black/45 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-white backdrop-blur-sm">
                  Ảnh bìa: {coverImage ? 'Tùy chỉnh' : (category || 'Chung')}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => coverInputRef.current?.click()}
                  disabled={isCompressingCover}
                  className="h-11 rounded-xl gap-2 font-bold"
                >
                  {isCompressingCover ? <Loader2 className="animate-spin w-4 h-4" /> : <Upload className="w-4 h-4" />}
                  {coverImage ? 'Đổi ảnh bìa' : 'Tải ảnh bìa lên'}
                </Button>
                {coverImage && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setCoverImage(null)}
                    className="h-11 rounded-xl gap-2 font-bold text-rose-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20"
                  >
                    <X className="w-4 h-4" />
                    Xóa ảnh, dùng ảnh danh mục
                  </Button>
                )}
                <span className="text-[11px] text-zinc-400">Ảnh được nén còn tối đa ~150KB và lưu cùng bộ thẻ.</span>
              </div>
              <input
                type="file"
                ref={coverInputRef}
                className="hidden"
                accept="image/*"
                onChange={handleCoverFileChange}
              />
            </div>
            <div className="space-y-3">
              <label className="text-[10px] font-extrabold text-zinc-400 uppercase tracking-[0.2em]">Mô tả</label>
              <Textarea 
                placeholder="Mô tả ngắn gọn về bộ thẻ này..." 
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="rounded-2xl border-zinc-200 dark:border-white/10 dark:bg-white/5 dark:text-white min-h-[120px] p-5 focus:ring-primary/20"
              />
            </div>
            <div className="space-y-3">
              <label className="text-[10px] font-extrabold text-zinc-400 uppercase tracking-[0.2em]">Màu đại diện</label>
              <div className="flex items-center gap-4">
                <Input 
                  type="color" 
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="w-16 h-12 p-1 rounded-xl cursor-pointer"
                />
                <div className="flex gap-2">
                  {['#059669', '#10b981', '#ef4444', '#f59e0b', '#3b82f6', '#8b5cf6', '#ec4899'].map(c => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setColor(c)}
                      className={`w-8 h-8 rounded-full border-2 transition-all ${color === c ? 'border-primary scale-110 shadow-lg' : 'border-transparent hover:scale-105'}`}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 pt-2">
              <div className="relative flex items-center">
                <input 
                  type="checkbox" 
                  id="isPublic" 
                  checked={isPublic}
                  onChange={(e) => setIsPublic(e.target.checked)}
                  className="w-5 h-5 text-primary rounded-lg border-zinc-300 dark:border-white/10 focus:ring-primary bg-white dark:bg-white/5"
                />
              </div>
              <label htmlFor="isPublic" className="text-xs font-bold text-zinc-600 dark:text-zinc-400 flex items-center gap-2 cursor-pointer select-none">
                <Globe size={16} className="text-zinc-400" />
                Công khai bộ thẻ này (Mọi người có thể tìm thấy và học)
              </label>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <Card className="border border-primary/20 border-dashed shadow-xl overflow-hidden bg-primary/5 rounded-3xl">
            <CardHeader className="p-8 pb-4">
              <CardTitle className="text-primary flex items-center gap-3 text-xl font-extrabold tracking-tight">
                <Sparkles className="w-6 h-6" />
                Tạo thẻ nhanh với AI
              </CardTitle>
              <CardDescription className="text-[10px] font-extrabold uppercase tracking-widest text-primary/60">Tạo bởi AI</CardDescription>
            </CardHeader>
            <CardContent className="p-8 pt-0 space-y-6">
              <div className="flex gap-4 items-center">
                <div 
                  onClick={() => document.getElementById('ai-image-upload')?.click()}
                  className={`flex-shrink-0 w-20 h-20 rounded-2xl border-2 border-dashed border-primary/20 flex flex-col items-center justify-center cursor-pointer hover:bg-primary/5 transition-all overflow-hidden ${aiImage ? 'border-solid' : ''}`}
                >
                  {aiImage ? (
                    <img src={aiImage} alt="AI input" className="w-full h-full object-cover" />
                  ) : (
                    <>
                      <ImageIcon className="w-6 h-6 text-primary/40" />
                      <span className="text-[8px] font-extrabold mt-1 text-primary/40">ẢNH</span>
                    </>
                  )}
                </div>
                <Textarea 
                  placeholder="Dán nội dung hoặc chọn ảnh bài học..." 
                  value={aiText}
                  onChange={(e) => setAiText(e.target.value)}
                  className="rounded-2xl border-primary/10 min-h-[80px] bg-white dark:bg-white/5 dark:text-white p-4 focus:ring-primary/20 flex-1"
                />
              </div>
              <div className="flex flex-col sm:flex-row gap-3">
                <Button 
                  type="button"
                  variant="outline"
                  onClick={() => pdfInputRef.current?.click()}
                  disabled={isProcessingPdf}
                  className="flex-1 border-primary/20 text-primary hover:bg-primary/5 h-12 rounded-xl gap-2 font-bold"
                >
                  {isProcessingPdf ? <Loader2 className="animate-spin w-4 h-4" /> : <FileText className="w-4 h-4" />}
                  Nhập từ file
                </Button>
                <input 
                  type="file" 
                  ref={pdfInputRef} 
                  className="hidden" 
                  accept="application/pdf,.docx,.txt,.md" 
                  onChange={handleDocumentUpload}
                />
              </div>
              <input 
                type="file" 
                id="ai-image-upload" 
                className="hidden" 
                accept="image/*" 
                onChange={handleAIImageUpload}
              />
              <Button 
                type="button"
                onClick={handleGenerateAI}
                disabled={isGenerating || !aiText.trim()}
                className="w-full bg-primary hover:bg-primary/90 text-white gap-3 h-14 rounded-2xl font-extrabold shadow-lg shadow-primary/20"
              >
                {isGenerating ? <Loader2 className="animate-spin w-5 h-5" /> : <Sparkles className="w-5 h-5" />}
                Tạo thẻ bằng AI
              </Button>
            </CardContent>
          </Card>

          <Card className="border border-emerald-500/20 border-dashed shadow-xl overflow-hidden bg-emerald-500/5 rounded-3xl">
            <CardHeader className="p-8 pb-4">
              <CardTitle className="text-emerald-600 dark:text-emerald-400 flex items-center gap-3 text-xl font-extrabold tracking-tight">
                <LinkIcon className="w-6 h-6" />
                Nhập từ URL hình ảnh
              </CardTitle>
              <CardDescription className="text-[10px] font-extrabold uppercase tracking-widest text-emerald-500/60">Nguồn bên ngoài</CardDescription>
            </CardHeader>
            <CardContent className="p-8 pt-0 space-y-6">
              <p className="text-xs text-emerald-600/80 dark:text-emerald-400/80 font-medium leading-relaxed">
                Nhập link hình ảnh (ví dụ từ GitHub) để tạo thẻ mới với hình ảnh minh họa.
              </p>
              <div className="flex gap-3">
                <Input 
                  id="urlInput"
                  placeholder="https://raw.githubusercontent.com/..." 
                  className="h-14 rounded-2xl border-emerald-500/10 bg-white dark:bg-white/5 dark:text-white px-5"
                />
                <Button 
                  type="button"
                  onClick={handleImportFromUrl}
                  disabled={isGenerating}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white h-14 px-8 rounded-2xl font-extrabold"
                >
                  {isGenerating ? <Loader2 className="animate-spin w-5 h-5" /> : 'Thêm'}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-zinc-100 dark:bg-white/5 rounded-xl flex items-center justify-center font-extrabold text-zinc-400">
                {cards.reduce((sum, card) => sum + countBuiltCards(toDraft(card)), 0)}
              </div>
              <h2 className="text-2xl font-extrabold text-zinc-900 dark:text-white tracking-tighter">Danh sách thẻ</h2>
            </div>
            <Button 
              type="button" 
              onClick={addCard}
              variant="outline" 
              className="border-primary text-primary hover:bg-primary/5 h-12 px-6 rounded-2xl gap-2 font-extrabold"
            >
              <Plus size={18} /> Thêm thẻ thủ công
            </Button>
          </div>

          <div className="space-y-6">
            {cards.map((card, index) => (
              <Card key={index} className="border border-zinc-200 dark:border-white/5 shadow-xl relative group bg-white dark:bg-[#0C0D0E] rounded-3xl overflow-hidden">
                <CardContent className="p-8 space-y-6">
                  <CardTypeFields
                    value={toDraft(card)}
                    onChange={(draft) => updateCardDraft(index, draft)}
                  />

                  <div className="space-y-3">
                    <label className="text-[9px] font-extrabold text-zinc-400 uppercase tracking-[0.2em] flex items-center gap-2">
                      <ImageIcon size={14} /> Link hình ảnh (Tùy chọn)
                    </label>
                    <Input 
                      placeholder="https://..." 
                      value={card.imageUrl || ''}
                      onChange={(e) => updateCard(index, 'imageUrl', e.target.value)}
                      className="h-12 px-5 rounded-2xl border-zinc-100 dark:border-white/5 dark:bg-white/5 dark:text-white focus:ring-primary/20 font-medium"
                    />
                    {card.imageUrl && (
                      <div className="mt-4 relative w-40 h-24 rounded-2xl overflow-hidden border border-zinc-200 dark:border-white/10 shadow-lg">
                        <img 
                          src={card.imageUrl} 
                          alt="Preview" 
                          className="w-full h-full object-cover"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            (e.target as HTMLImageElement).src = 'https://placehold.co/400x300?text=Lỗi+ảnh';
                          }}
                        />
                      </div>
                    )}
                  </div>

                  {cards.length > 1 && (
                    <button 
                      type="button"
                      onClick={() => removeCard(index)}
                      className="absolute top-6 right-6 p-2 bg-zinc-50 dark:bg-white/5 text-zinc-400 hover:text-rose-500 rounded-xl shadow-sm opacity-0 group-hover:opacity-100 transition-all"
                    >
                      <Trash2 size={18} />
                    </button>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        <div className="fixed bottom-10 left-1/2 -tranzinc-x-1/2 md:left-auto md:right-10 md:tranzinc-x-0 z-50">
          <Button 
            type="submit"
            disabled={isSubmitting}
            className="bg-primary hover:bg-primary/90 text-white px-10 h-16 rounded-2xl shadow-2xl shadow-primary/30 gap-3 text-xl font-extrabold transition-all active:scale-95"
          >
            {isSubmitting ? <Loader2 className="animate-spin w-6 h-6" /> : <Save className="w-6 h-6" />}
            Lưu bộ thẻ
          </Button>
        </div>
      </form>
    </div>
  );
}
