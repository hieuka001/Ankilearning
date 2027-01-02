// Lõi giọng đọc đám mây phía máy chủ.
// Nguồn chính: giọng neural của Microsoft Edge (read-aloud, không cần key).
// Nguồn dự phòng: Google Translate TTS (một giọng mỗi ngôn ngữ) để việc đọc
// không bao giờ đứt nếu nguồn chính lỗi. Không có key nào ở phía trình duyệt.

import { createHash, randomUUID } from "node:crypto";
import { AiServerError } from "./_aiCore.js";

export const TTS_VOICES = {
  "en-female": { edge: "en-US-AriaNeural", lang: "en", label: "Tiếng Anh · Nữ" },
  "en-male": { edge: "en-US-GuyNeural", lang: "en", label: "Tiếng Anh · Nam" },
  "vi-female": { edge: "vi-VN-HoaiMyNeural", lang: "vi", label: "Tiếng Việt · Nữ" },
  "vi-male": { edge: "vi-VN-NamMinhNeural", lang: "vi", label: "Tiếng Việt · Nam" },
} as const;

export type TtsVoiceId = keyof typeof TTS_VOICES;

export const isTtsVoiceId = (value: unknown): value is TtsVoiceId =>
  typeof value === "string" && value in TTS_VOICES;

export const MAX_TTS_CHARS = 600;

const EDGE_TRUSTED_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION = "1-143.0.3650.75";

/** Token chống lạm dụng mà dịch vụ read-aloud yêu cầu (thuật toán công khai của edge-tts). */
export const secMsGecToken = (nowMs = Date.now()): string => {
  let ticks = nowMs / 1000 + 11644473600; // giây từ 1601-01-01
  ticks -= ticks % 300; // làm tròn xuống mốc 5 phút
  ticks *= 1e7; // đơn vị 100ns
  return createHash("sha256")
    .update(`${ticks.toFixed(0)}${EDGE_TRUSTED_TOKEN}`)
    .digest("hex")
    .toUpperCase();
};

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const buildSsml = (text: string, voiceId: TtsVoiceId, ratePercent = 0): string => {
  const voice = TTS_VOICES[voiceId];
  const rate = Math.max(-50, Math.min(100, Math.round(ratePercent)));
  const sign = rate >= 0 ? "+" : "";
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${voice.lang === "vi" ? "vi-VN" : "en-US"}'><voice name='${voice.edge}'><prosody pitch='+0Hz' rate='${sign}${rate}%' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
};

/** Tổng hợp bằng giọng Edge qua WebSocket. Ném lỗi nếu không nhận được audio. */
export const synthesizeEdge = (
  text: string,
  voiceId: TtsVoiceId,
  ratePercent = 0,
  timeoutMs = 20000,
): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const connectionId = randomUUID().replaceAll("-", "");
    const url =
      `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
      `?TrustedClientToken=${EDGE_TRUSTED_TOKEN}&ConnectionId=${connectionId}` +
      `&Sec-MS-GEC=${secMsGecToken()}&Sec-MS-GEC-Version=${EDGE_GEC_VERSION}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (error) {
      reject(error);
      return;
    }
    ws.binaryType = "arraybuffer";
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* bỏ qua */ }
      reject(new Error("Edge TTS timeout"));
    }, timeoutMs);

    ws.onopen = () => {
      const timestamp = new Date().toISOString();
      ws.send(
        `X-Timestamp:${timestamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: { sentenceBoundaryEnabled: "false", wordBoundaryEnabled: "false" },
                  outputFormat: "audio-24khz-48kbitrate-mono-mp3",
                },
              },
            },
          }),
      );
      ws.send(
        `X-RequestId:${connectionId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${timestamp}Z\r\nPath:ssml\r\n\r\n` +
          buildSsml(text, voiceId, ratePercent),
      );
    };
    ws.onmessage = (event: MessageEvent) => {
      if (typeof event.data === "string") {
        if (event.data.includes("Path:turn.end")) {
          clearTimeout(timer);
          try { ws.close(); } catch { /* bỏ qua */ }
          const audio = Buffer.concat(chunks);
          if (audio.length > 0) resolve(audio);
          else reject(new Error("Edge TTS trả về audio rỗng"));
        }
        return;
      }
      const buf = Buffer.from(event.data as ArrayBuffer);
      if (buf.length < 2) return;
      const headerLength = buf.readUInt16BE(0);
      const header = buf.subarray(2, 2 + headerLength).toString("utf8");
      if (header.includes("Path:audio")) chunks.push(buf.subarray(2 + headerLength));
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Edge TTS WebSocket lỗi"));
    };
  });

/** Cắt text thành đoạn <= maxChars theo ranh giới câu/từ (cho nguồn dự phòng). */
export const chunkText = (text: string, maxChars = 180): string[] => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(". ", maxChars);
    if (cut < maxChars * 0.4) cut = rest.lastIndexOf(" ", maxChars);
    if (cut <= 0) cut = maxChars;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  return chunks.filter(Boolean);
};

/** Nguồn dự phòng Google Translate TTS: một giọng mỗi ngôn ngữ, đoạn <=180 ký tự. */
export const synthesizeGoogleFallback = async (
  text: string,
  voiceId: TtsVoiceId,
  fetchFn: typeof fetch = fetch,
): Promise<Buffer> => {
  const lang = TTS_VOICES[voiceId].lang;
  const parts: Buffer[] = [];
  for (const chunk of chunkText(text, 180)) {
    const url =
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob` +
      `&tl=${lang}&q=${encodeURIComponent(chunk)}`;
    const response = await fetchFn(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
    });
    if (!response.ok) throw new Error(`Google TTS HTTP ${response.status}`);
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.length === 0) throw new Error("Google TTS trả về audio rỗng");
    parts.push(buf);
  }
  return Buffer.concat(parts);
};

export type TtsResult = { audio: Buffer; provider: "edge" | "google" };

/** Edge trước, lỗi thì rơi về Google; cả hai lỗi mới ném lỗi cho client tự đọc bằng giọng máy. */
export const synthesizeSpeech = async (
  text: string,
  voiceId: TtsVoiceId,
  ratePercent = 0,
): Promise<TtsResult> => {
  try {
    const audio = await synthesizeEdge(text, voiceId, ratePercent);
    return { audio, provider: "edge" };
  } catch (edgeError) {
    console.error("Edge TTS lỗi, chuyển nguồn dự phòng:", edgeError);
    const audio = await synthesizeGoogleFallback(text, voiceId);
    return { audio, provider: "google" };
  }
};

/** Giới hạn lượt đọc mỗi người mỗi ngày (rộng rãi, tách khỏi hạn mức AI). */
export class TtsDailyLimiter {
  private counts = new Map<string, number>();
  constructor(private limit = 1000) {}

  consume(uid: string, dateKey = new Date().toISOString().slice(0, 10)): number {
    const key = `${dateKey}:${uid}`;
    const used = this.counts.get(key) || 0;
    if (used >= this.limit) {
      throw new AiServerError(
        "RATE_LIMITED",
        "Bạn đã dùng hết lượt giọng đọc đám mây hôm nay. App sẽ đọc bằng giọng của máy.",
        429,
      );
    }
    this.counts.set(key, used + 1);
    if (this.counts.size > 5000) {
      for (const existing of this.counts.keys()) {
        if (!existing.startsWith(`${dateKey}:`)) this.counts.delete(existing);
      }
    }
    return this.limit - used - 1;
  }
}
