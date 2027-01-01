// Endpoint AI dùng chung phía máy chủ.
// - GET  /api/ai : trạng thái cấu hình (chỉ báo có key hay chưa, không lộ key)
// - POST /api/ai : { contents, config } + Authorization: Bearer <Firebase ID token>
// Key đọc từ biến môi trường Vercel: GEMINI_API_KEY, GROQ_API_KEY,
// OPENROUTER_API_KEY. Chưa có key nào thì trả AI_NOT_CONFIGURED để app tự
// rơi về key cá nhân (BYOK) như cũ.

import {
  AiServerError,
  DailyRateLimiter,
  callProviders,
  configuredProviderNames,
  verifyFirebaseIdToken,
  type AiEnv,
} from "./_aiCore.js";

export const maxDuration = 60;

const limiter = new DailyRateLimiter();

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
  const env: AiEnv = process.env as AiEnv;
  try {
    if (req.method === "GET") {
      const providers = configuredProviderNames(env);
      return sendJson(res, 200, { configured: providers.length > 0, providers });
    }
    if (req.method !== "POST") {
      return sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "Chỉ hỗ trợ GET và POST." } });
    }

    const providers = configuredProviderNames(env);
    if (providers.length === 0) {
      throw new AiServerError("AI_NOT_CONFIGURED", "AI dùng chung chưa được cấu hình key phía máy chủ.", 503);
    }

    const authHeader = String(req.headers?.authorization || "");
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!token) {
      throw new AiServerError("UNAUTHORIZED", "Vui lòng đăng nhập để dùng AI dùng chung.", 401);
    }
    const projectId = env.FIREBASE_PROJECT_ID?.trim() || "anki-learning-78dac";
    const { uid } = await verifyFirebaseIdToken(token, projectId);

    const payload = await readBody(req);
    if (!payload || payload.contents === undefined) {
      throw new AiServerError("BAD_REQUEST", "Yêu cầu AI thiếu nội dung.", 400);
    }

    const remaining = limiter.consume(uid);
    const result = await callProviders(payload, env);
    return sendJson(res, 200, { text: result.text, provider: result.provider, model: result.model, remaining });
  } catch (error: any) {
    if (error instanceof AiServerError) {
      return sendJson(res, error.status, { error: { code: error.code, message: error.message } });
    }
    console.error("api/ai error:", error);
    return sendJson(res, 500, {
      error: { code: "INTERNAL", message: "Máy chủ AI gặp lỗi. Vui lòng thử lại sau." },
    });
  }
}
