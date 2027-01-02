// Endpoint giọng đọc đám mây.
// POST /api/tts { text, voice, rate } + Authorization: Bearer <Firebase ID token>
// Trả về audio MP3. Chưa đăng nhập -> 401; client tự rơi về giọng của máy.

import { AiServerError, verifyFirebaseIdToken } from "./_aiCore.js";
import { MAX_TTS_CHARS, TtsDailyLimiter, isTtsVoiceId, synthesizeSpeech } from "./_ttsCore.js";

export const maxDuration = 30;

const limiter = new TtsDailyLimiter();

const sendJson = (res: any, status: number, body: any) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

const readBody = async (req: any): Promise<any> => {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  return JSON.parse(raw);
};

export default async function handler(req: any, res: any) {
  try {
    if (req.method !== "POST") {
      return sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Chỉ hỗ trợ POST." } });
    }

    const authHeader = String(req.headers?.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      throw new AiServerError("UNAUTHORIZED", "Vui lòng đăng nhập để dùng giọng đọc đám mây.", 401);
    }
    const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || "anki-learning-78dac";
    const { uid } = await verifyFirebaseIdToken(token, projectId);

    const payload = await readBody(req);
    const text = typeof payload?.text === "string" ? payload.text.trim() : "";
    if (!text) {
      throw new AiServerError("BAD_REQUEST", "Thiếu nội dung cần đọc.", 400);
    }
    if (text.length > MAX_TTS_CHARS) {
      throw new AiServerError("BAD_REQUEST", `Nội dung đọc tối đa ${MAX_TTS_CHARS} ký tự mỗi lượt.`, 400);
    }
    const voice = isTtsVoiceId(payload?.voice) ? payload.voice : "vi-female";
    const rate = typeof payload?.rate === "number" ? payload.rate : 0;

    limiter.consume(uid);
    const { audio, provider } = await synthesizeSpeech(text, voice, rate);

    res.statusCode = 200;
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", String(audio.length));
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("X-Tts-Provider", provider);
    res.end(audio);
  } catch (error: any) {
    if (error instanceof AiServerError) {
      return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
    }
    console.error("api/tts error:", error);
    return sendJson(res, 502, {
      error: { code: "TTS_UNAVAILABLE", message: "Giọng đọc đám mây tạm thời không khả dụng." },
    });
  }
}
