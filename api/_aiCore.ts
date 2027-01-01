// Lõi điều phối AI phía máy chủ (key dùng chung).
// File bắt đầu bằng "_" nên Vercel không biến nó thành route riêng;
// route thật là api/ai.ts. Logic tách ra đây để test bằng stub fetch.
//
// Key CHỈ đọc từ biến môi trường phía máy chủ (GEMINI_API_KEY, GROQ_API_KEY,
// OPENROUTER_API_KEY) — tuyệt đối không nhúng vào code/bundle trình duyệt.

import { createVerify } from "node:crypto";

export type AiEnv = {
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  FIREBASE_PROJECT_ID?: string;
};

export type AiRequestPayload = {
  contents: any;
  config?: {
    systemInstruction?: string;
    temperature?: number;
    maxOutputTokens?: number;
    responseMimeType?: string;
    responseSchema?: any;
  };
};

export class AiServerError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 500) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

type Provider = {
  name: string;
  model: string;
  kind: "gemini" | "openai-compat";
  apiKey: string;
  baseUrl?: string;
};

// Thứ tự điều phối: nguồn miễn phí hào phóng nhất trước, model chất lượng
// cao nhưng ít lượt (gemini-3.8-flash ~20 lượt/ngày) để dành cuối cùng.
export const buildProviderChain = (env: AiEnv, hasMedia: boolean): Provider[] => {
  const chain: Provider[] = [];
  const gemini = env.GEMINI_API_KEY?.trim();
  const groq = env.GROQ_API_KEY?.trim();
  const openrouter = env.OPENROUTER_API_KEY?.trim();

  if (gemini) {
    chain.push({ name: "gemini", model: "gemini-3.5-flash-lite", kind: "gemini", apiKey: gemini });
  }
  // Ảnh/media (inlineData) chỉ Gemini đọc được — các nguồn còn lại chỉ nhận text.
  if (!hasMedia && groq) {
    chain.push({ name: "groq", model: "openai/gpt-oss-120b", kind: "openai-compat", apiKey: groq, baseUrl: "https://api.groq.com/openai/v1" });
    chain.push({ name: "groq", model: "qwen/qwen3.8-27b", kind: "openai-compat", apiKey: groq, baseUrl: "https://api.groq.com/openai/v1" });
  }
  if (!hasMedia && openrouter) {
    chain.push({ name: "openrouter", model: "openrouter/free", kind: "openai-compat", apiKey: openrouter, baseUrl: "https://openrouter.ai/api/v1" });
    chain.push({ name: "openrouter", model: "google/gemma-4-31b-it:free", kind: "openai-compat", apiKey: openrouter, baseUrl: "https://openrouter.ai/api/v1" });
  }
  if (gemini) {
    chain.push({ name: "gemini", model: "gemini-3.8-flash", kind: "gemini", apiKey: gemini });
  }
  return chain;
};

export const configuredProviderNames = (env: AiEnv): string[] => {
  const names: string[] = [];
  if (env.GEMINI_API_KEY?.trim()) names.push("gemini");
  if (env.GROQ_API_KEY?.trim()) names.push("groq");
  if (env.OPENROUTER_API_KEY?.trim()) names.push("openrouter");
  return names;
};

const normalizePart = (part: any) => (typeof part === "string" ? { text: part } : part);

export const normalizeContents = (contents: any) => {
  if (!Array.isArray(contents)) {
    return [{ role: "user", parts: [{ text: String(contents ?? "") }] }];
  }
  const isContentList = contents.every(
    (item) => item && typeof item === "object" && ("role" in item || "parts" in item)
  );
  if (isContentList) {
    return contents.map((item) => ({
      role: item.role || "user",
      parts: Array.isArray(item.parts) ? item.parts.map(normalizePart) : [normalizePart(item)],
    }));
  }
  return [{ role: "user", parts: contents.map(normalizePart) }];
};

export const payloadHasMedia = (payload: AiRequestPayload): boolean => {
  const contents = normalizeContents(payload.contents);
  return contents.some((content) =>
    content.parts.some((part: any) => part && typeof part === "object" && part.inlineData)
  );
};

const extractText = (payload: AiRequestPayload): string => {
  const contents = normalizeContents(payload.contents);
  return contents
    .flatMap((content) => content.parts)
    .map((part: any) => (typeof part?.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n");
};

type FetchFn = typeof fetch;

const callGemini = async (provider: Provider, payload: AiRequestPayload, fetchFn: FetchFn) => {
  const config = payload.config || {};
  const body: any = {
    contents: normalizeContents(payload.contents),
    generationConfig: {
      temperature: config.temperature ?? 0.7,
      maxOutputTokens: config.maxOutputTokens,
      responseMimeType: config.responseMimeType,
      responseSchema: config.responseSchema,
      // Gemini 3.x tính token "suy nghĩ" vào cùng ngân sách output; mức low
      // giữ tốc độ nhanh và chừa ngân sách cho JSON kết quả (như client cũ).
      thinkingConfig: { thinkingLevel: "low" },
    },
  };
  if (config.systemInstruction) {
    body.systemInstruction = { parts: [{ text: config.systemInstruction }] };
  }
  const response = await fetchFn(
    `https://generativelanguage.googleapis.com/v1beta/models/${provider.model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": provider.apiKey },
      body: JSON.stringify(body),
    }
  );
  const data: any = await response.json().catch(() => null);
  if (!response.ok) {
    throw new AiServerError("PROVIDER_ERROR", `Gemini ${provider.model} lỗi ${response.status}`, response.status);
  }
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const text = parts.map((part: any) => part?.text || "").join("");
  if (!text) {
    throw new AiServerError("PROVIDER_EMPTY", `Gemini ${provider.model} không trả nội dung`, 502);
  }
  return text;
};

const callOpenAiCompat = async (provider: Provider, payload: AiRequestPayload, fetchFn: FetchFn) => {
  const config = payload.config || {};
  const messages: any[] = [];
  if (config.systemInstruction) messages.push({ role: "system", content: config.systemInstruction });
  messages.push({ role: "user", content: extractText(payload) });

  const body: any = {
    model: provider.model,
    messages,
    temperature: config.temperature ?? 0.7,
    max_tokens: config.maxOutputTokens,
  };
  // JSON mode tương đương responseSchema của Gemini; phía client vẫn dùng
  // parseJson sẵn có để đọc kết quả. Schema chi tiết được mô tả trong prompt.
  if (config.responseMimeType === "application/json") {
    body.response_format = { type: "json_object" };
  }
  const response = await fetchFn(`${provider.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify(body),
  });
  const data: any = await response.json().catch(() => null);
  if (!response.ok) {
    throw new AiServerError("PROVIDER_ERROR", `${provider.name} ${provider.model} lỗi ${response.status}`, response.status);
  }
  const text = data?.choices?.[0]?.message?.content || "";
  if (!text) {
    throw new AiServerError("PROVIDER_EMPTY", `${provider.name} ${provider.model} không trả nội dung`, 502);
  }
  return text;
};

// Gọi lần lượt các nguồn; lỗi 429/quota/5xx/key hỏng/model bị gỡ thì chuyển
// nguồn tiếp theo ngay, không retry cùng nguồn.
export const callProviders = async (
  payload: AiRequestPayload,
  env: AiEnv,
  fetchFn: FetchFn = fetch
): Promise<{ text: string; provider: string; model: string }> => {
  const chain = buildProviderChain(env, payloadHasMedia(payload));
  if (chain.length === 0) {
    throw new AiServerError(
      "AI_NOT_CONFIGURED",
      "AI dùng chung chưa được cấu hình key phía máy chủ.",
      503
    );
  }
  let lastError: any = null;
  for (const provider of chain) {
    try {
      const text =
        provider.kind === "gemini"
          ? await callGemini(provider, payload, fetchFn)
          : await callOpenAiCompat(provider, payload, fetchFn);
      return { text, provider: provider.name, model: provider.model };
    } catch (error: any) {
      lastError = error;
      // Mọi lỗi của một nguồn (429, 5xx, mạng, key sai, model bị gỡ) đều
      // chuyển sang nguồn tiếp theo; chỉ dừng khi hết chuỗi.
      continue;
    }
  }
  throw new AiServerError(
    "AI_ALL_PROVIDERS_FAILED",
    "Tất cả nguồn AI dùng chung đều đang bận hoặc hết hạn mức hôm nay. Vui lòng thử lại sau, hoặc dán key cá nhân trong Cài đặt.",
    502
  );
};

// ---------- Xác minh Firebase ID token (JWT RS256, không thêm dependency) ----------

const FIREBASE_CERTS_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

let certCache: { certs: Record<string, string>; expiresAt: number } | null = null;

const fetchFirebaseCerts = async (fetchFn: FetchFn): Promise<Record<string, string>> => {
  if (certCache && certCache.expiresAt > Date.now()) return certCache.certs;
  const response = await fetchFn(FIREBASE_CERTS_URL);
  if (!response.ok) throw new Error(`Không lấy được khóa xác minh Firebase (${response.status})`);
  const certs = (await response.json()) as Record<string, string>;
  const cacheControl = response.headers?.get?.("cache-control") || "";
  const maxAge = Number(cacheControl.match(/max-age=(\d+)/)?.[1] || 3600);
  certCache = { certs, expiresAt: Date.now() + maxAge * 1000 };
  return certs;
};

const base64UrlToBuffer = (value: string) =>
  Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");

export const verifyFirebaseIdToken = async (
  token: string,
  projectId: string,
  fetchFn: FetchFn = fetch
): Promise<{ uid: string; email?: string }> => {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new AiServerError("UNAUTHORIZED", "Phiên đăng nhập không hợp lệ.", 401);

  let header: any;
  let claims: any;
  try {
    header = JSON.parse(base64UrlToBuffer(parts[0]).toString("utf8"));
    claims = JSON.parse(base64UrlToBuffer(parts[1]).toString("utf8"));
  } catch {
    throw new AiServerError("UNAUTHORIZED", "Phiên đăng nhập không hợp lệ.", 401);
  }

  const now = Math.floor(Date.now() / 1000);
  const validClaims =
    header.alg === "RS256" &&
    typeof header.kid === "string" &&
    claims.aud === projectId &&
    claims.iss === `https://securetoken.google.com/${projectId}` &&
    typeof claims.sub === "string" &&
    claims.sub.length > 0 &&
    typeof claims.exp === "number" &&
    claims.exp > now &&
    typeof claims.iat === "number" &&
    claims.iat <= now + 300;
  if (!validClaims) {
    throw new AiServerError("UNAUTHORIZED", "Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.", 401);
  }

  const certs = await fetchFirebaseCerts(fetchFn);
  const cert = certs[header.kid];
  if (!cert) throw new AiServerError("UNAUTHORIZED", "Phiên đăng nhập không hợp lệ.", 401);

  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  const ok = verifier.verify(cert, base64UrlToBuffer(parts[2]));
  if (!ok) throw new AiServerError("UNAUTHORIZED", "Phiên đăng nhập không hợp lệ.", 401);

  return { uid: claims.sub, email: claims.email };
};

// ---------- Giới hạn lượt theo người/ngày (Asia/Ho_Chi_Minh) ----------

export const DAILY_LIMIT = 60;

export const vietnamDateKey = (date = new Date()): string =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);

// Bộ đếm trong bộ nhớ của instance serverless. Giới hạn này là "mềm":
// instance khởi động lại hoặc nhiều instance song song có thể đếm lệch,
// nhưng đủ chặn một người đốt hết hạn mức chung trong thời gian ngắn.
// Muốn đếm bền tuyệt đối cần kho phía máy chủ có quyền ghi (vd Firestore
// bằng service account) — ghi rõ trong báo cáo để anh quyết sau.
export class DailyRateLimiter {
  private counts = new Map<string, number>();
  private limit: number;

  constructor(limit = DAILY_LIMIT) {
    this.limit = limit;
  }

  // Trả về số lượt còn lại sau khi tính lượt này; ném lỗi khi vượt giới hạn.
  consume(uid: string, dateKey = vietnamDateKey()): number {
    const key = `${dateKey}:${uid}`;
    const used = this.counts.get(key) || 0;
    if (used >= this.limit) {
      throw new AiServerError(
        "RATE_LIMITED",
        `Bạn đã dùng hết ${this.limit} lượt AI dùng chung hôm nay. Lượt mới sẽ có vào ngày mai, hoặc bạn có thể dán key cá nhân trong Cài đặt để dùng tiếp.`,
        429
      );
    }
    this.counts.set(key, used + 1);
    // Dọn các ngày cũ để Map không phình vô hạn trong instance sống lâu.
    if (this.counts.size > 5000) {
      for (const existing of this.counts.keys()) {
        if (!existing.startsWith(`${dateKey}:`)) this.counts.delete(existing);
      }
    }
    return this.limit - used - 1;
  }

  remaining(uid: string, dateKey = vietnamDateKey()): number {
    return Math.max(0, this.limit - (this.counts.get(`${dateKey}:${uid}`) || 0));
  }
}
