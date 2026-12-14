const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

const encoder = new TextEncoder();
const loginAttempts = new Map();
const challengeAttempts = new Map();
const SESSION_COOKIE = "__Host-rf_admin";

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  if (!origin || origin === new URL(request.url).origin || origin !== env.ALLOWED_ORIGIN) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, x-csrf-token",
    "access-control-max-age": "86400",
    "vary": "Origin",
  };
}

function withCors(response, headers) {
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: merged,
  });
}

function randomHex(bytes = 24) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
}

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(value) {
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  return atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function hasLeadingZeroBits(bytes, bits) {
  const whole = Math.floor(bits / 8);
  const rest = bits % 8;
  for (let i = 0; i < whole; i++) if (bytes[i] !== 0) return false;
  return rest === 0 || (bytes[whole] >> (8 - rest)) === 0;
}

function validArticlePath(value) {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 500
    && value.startsWith("/")
    && !value.includes("\\")
    && !/[?#\u0000-\u001f]/.test(value);
}

async function readJson(request, limit = 8192) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > limit) return null;
  const text = await request.text();
  if (encoder.encode(text).byteLength > limit) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

async function issueChallenge(request, env) {
  const url = new URL(request.url);
  const article = url.searchParams.get("path") || "";
  if (!validArticlePath(article)) return json({ error: "مسار المقال غير صالح." }, 400);
  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const clientKey = toHex(await sha256(ip));
  if (challengeAttempts.size > 5000) {
    for (const [entry, state] of challengeAttempts) if (state.until <= now) challengeAttempts.delete(entry);
  }
  const attempts = challengeAttempts.get(clientKey) || { count: 0, until: now + 60000 };
  if (attempts.until <= now) { attempts.count = 0; attempts.until = now + 60000; }
  if (attempts.count >= 30) return json({ error: "طلبات تحقق كثيرة. انتظر دقيقة ثم حاول مجددًا." }, 429);
  attempts.count += 1;
  challengeAttempts.set(clientKey, attempts);
  const id = randomHex(16);
  const nonce = randomHex(24);
  await env.DB.prepare(
    "INSERT INTO comment_challenges (id, nonce, article_path, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(id, nonce, article, now, now + 180000).run();
  // Opportunistic bounded cleanup; old challenges contain no visitor identity.
  await env.DB.prepare(
    "DELETE FROM comment_challenges WHERE expires_at < ?",
  ).bind(now - 3600000).run();
  return json({ id, nonce, difficulty: Math.max(10, Math.min(20, Number(env.POW_DIFFICULTY) || 14)), expiresIn: 180 });
}

async function submitComment(request, env) {
  const data = await readJson(request);
  if (!data) return json({ error: "تعذر قراءة الطلب." }, 400);
  const article = data.articlePath;
  const nickname = typeof data.nickname === "string" ? data.nickname.trim() : "";
  const body = typeof data.body === "string" ? data.body.trim() : "";
  if (!validArticlePath(article)) return json({ error: "مسار المقال غير صالح." }, 400);
  if (nickname.length < 2 || nickname.length > 40) return json({ error: "الاسم يجب أن يكون بين حرفين و40 حرفًا." }, 400);
  if (body.length < 3 || body.length > 2000) return json({ error: "التعليق يجب أن يكون بين 3 و2000 حرف." }, 400);
  if (typeof data.website === "string" && data.website.trim()) return json({ ok: true, message: "تم استلام تعليقك للمراجعة." });

  const challengeId = typeof data.challengeId === "string" ? data.challengeId : "";
  const proof = typeof data.proof === "string" ? data.proof : "";
  const counter = typeof data.counter === "string" ? data.counter : "";
  if (!/^[a-f0-9]{32}$/.test(challengeId) || !/^\d{1,16}$/.test(counter)) {
    return json({ error: "انتهت صلاحية التحقق. حاول مجددًا." }, 400);
  }
  const challenge = await env.DB.prepare(
    "SELECT nonce, article_path, expires_at, consumed FROM comment_challenges WHERE id = ?",
  ).bind(challengeId).first();
  if (!challenge || challenge.consumed || challenge.expires_at < Date.now() || challenge.article_path !== article) {
    return json({ error: "انتهت صلاحية التحقق. حاول مجددًا." }, 409);
  }
  const difficulty = Math.max(10, Math.min(20, Number(env.POW_DIFFICULTY) || 14));
  const digest = await sha256(challenge.nonce + ":" + counter);
  if (!hasLeadingZeroBits(digest, difficulty) || !constantTimeEqual(toHex(digest), proof)) {
    return json({ error: "فشل التحقق من الطلب." }, 400);
  }

  const id = randomHex(16);
  const now = Date.now();
  const results = await env.DB.batch([
    env.DB.prepare(
      "UPDATE comment_challenges SET consumed = 1 WHERE id = ? AND consumed = 0 AND expires_at >= ?",
    ).bind(challengeId, now),
    env.DB.prepare(
      "INSERT INTO comments (id, article_path, nickname, body, status, created_at) SELECT ?, ?, ?, ?, 'pending', ? WHERE changes() = 1",
    ).bind(id, article, nickname, body, now),
  ]);
  if (!results[1] || results[1].meta.changes !== 1) {
    return json({ error: "تم استخدام طلب التحقق أو انتهت صلاحيته. حاول مجددًا." }, 409);
  }
  return json({ ok: true, message: "وصل تعليقك، وسيظهر بعد مراجعته." }, 201);
}

async function listComments(request, env) {
  const url = new URL(request.url);
  const article = url.searchParams.get("path") || "";
  if (!validArticlePath(article)) return json({ error: "مسار المقال غير صالح." }, 400);
  const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || Number(env.MAX_PAGE_SIZE) || 20));
  const cursor = url.searchParams.get("before");
  let cursorTime = null;
  let cursorId = null;
  if (cursor) {
    try {
      const decoded = fromBase64Url(cursor);
      const split = decoded.indexOf(":");
      const timeText = decoded.slice(0, split);
      const idText = decoded.slice(split + 1);
      if (split < 1 || !/^\d{1,16}$/.test(timeText) || !/^[a-f0-9]{32}$/.test(idText)) {
        return json({ error: "مؤشر الصفحة غير صالح." }, 400);
      }
      const parsedTime = Number(timeText);
      if (!Number.isSafeInteger(parsedTime) || parsedTime < 0) {
        return json({ error: "مؤشر الصفحة غير صالح." }, 400);
      }
      cursorTime = parsedTime;
      cursorId = idText;
    } catch {
      return json({ error: "مؤشر الصفحة غير صالح." }, 400);
    }
  }
  const rows = cursorTime !== null
    ? await env.DB.prepare(
      "SELECT id, nickname, body, created_at FROM comments WHERE article_path = ? AND status = 'approved' AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?",
    ).bind(article, cursorTime, cursorTime, cursorId, limit + 1).all()
    : await env.DB.prepare(
      "SELECT id, nickname, body, created_at FROM comments WHERE article_path = ? AND status = 'approved' ORDER BY created_at DESC, id DESC LIMIT ?",
    ).bind(article, limit + 1).all();
  const items = rows.results.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor = rows.results.length > limit && last
    ? toBase64Url(String(last.created_at) + ":" + last.id)
    : null;
  return json({
    comments: items,
    nextCursor,
  }, 200, { "cache-control": "public, max-age=30, s-maxage=60" });
}

function parseCookies(request) {
  return (request.headers.get("cookie") || "").split(";").map((part) => part.trim());
}

async function createSession(sessionId, expiry, secret) {
  const payload = toBase64Url(JSON.stringify({ id: sessionId, expiry }));
  const signature = toHex(await hmac(payload, secret));
  return payload + "." + signature;
}

async function readSession(request, env) {
  const entry = parseCookies(request).find((part) => part.startsWith(SESSION_COOKIE + "="));
  if (!entry || !env.SESSION_SECRET) return null;
  const token = entry.slice(SESSION_COOKIE.length + 1);
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = toHex(await hmac(payload, env.SESSION_SECRET));
  if (!constantTimeEqual(signature, expected)) return null;
  try {
    const decoded = JSON.parse(fromBase64Url(payload));
    if (!decoded || !/^[a-f0-9]{48}$/.test(decoded.id) || !Number.isSafeInteger(decoded.expiry) || decoded.expiry <= Date.now()) return null;
    const record = await env.DB.prepare(
      "SELECT csrf_token, expires_at FROM admin_sessions WHERE id = ?",
    ).bind(decoded.id).first();
    if (!record || record.expires_at <= Date.now() || record.expires_at !== decoded.expiry) return null;
    return { id: decoded.id, csrf: record.csrf_token, expiry: record.expires_at };
  } catch {
    return null;
  }
}

async function adminLogin(request, env) {
  const data = await readJson(request, 2048);
  const password = typeof data?.password === "string" ? data.password : "";
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return json({ error: "إعدادات الإدارة غير مكتملة." }, 503);
  const now = Date.now();
  if (loginAttempts.size > 5000) { for (const [entry, state] of loginAttempts) if (state.until <= now) loginAttempts.delete(entry); }
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const key = toHex(await sha256(ip));
  const attempts = loginAttempts.get(key) || { count: 0, until: now + 900000 };
  if (attempts.until <= now) { attempts.count = 0; attempts.until = now + 900000; }
  if (attempts.count >= 6) return json({ error: "محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا." }, 429);
  const supplied = toHex(await sha256(password));
  const expected = toHex(await sha256(env.ADMIN_PASSWORD));
  if (!constantTimeEqual(supplied, expected)) {
    attempts.count += 1;
    loginAttempts.set(key, attempts);
    return json({ error: "كلمة المرور غير صحيحة." }, 401);
  }
  loginAttempts.delete(key);
  const sessionId = randomHex(24);
  const csrf = randomHex(24);
  const expiry = now + 8 * 60 * 60 * 1000;
  await env.DB.prepare(
    "INSERT INTO admin_sessions (id, csrf_token, expires_at) VALUES (?, ?, ?)",
  ).bind(sessionId, csrf, expiry).run();
  const token = await createSession(sessionId, expiry, env.SESSION_SECRET);
  return json({ ok: true, csrf, expiresAt: expiry }, 200, {
    "set-cookie": SESSION_COOKIE + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=28800",
  });
}

async function requireAdmin(request, env, mutation = false) {
  const session = await readSession(request, env);
  if (!session) return { error: json({ error: "يلزم تسجيل الدخول." }, 401) };
  if (mutation && !constantTimeEqual(request.headers.get("x-csrf-token") || "", session.csrf)) {
    return { error: json({ error: "رمز حماية الطلب غير صالح." }, 403) };
  }
  return { session };
}


async function submitSuggestion(request, env) {
  const data = await readJson(request, 4096);
  if (!data) return json({ error: "تعذر قراءة الطلب." }, 400);
  if (typeof data.website === "string" && data.website.trim()) return json({ ok: true, message: "وصل اقتراحك، شكرًا لمساهمتك." }, 201);
  const title = typeof data.title === "string" ? data.title.trim() : "";
  const category = typeof data.category === "string" ? data.category : "";
  const details = typeof data.details === "string" ? data.details.trim() : "";
  const nickname = typeof data.nickname === "string" ? data.nickname.trim() : "";
  if (title.length < 5 || title.length > 100) return json({ error: "عنوان الاقتراح يجب أن يكون بين 5 و100 حرف." }, 400);
  if (!["books", "events", "community", "website", "other"].includes(category)) return json({ error: "نوع الاقتراح غير صالح." }, 400);
  if (details.length < 10 || details.length > 1500) return json({ error: "التفاصيل يجب أن تكون بين 10 و1500 حرف." }, 400);
  if (nickname.length > 40) return json({ error: "الاسم لا يمكن أن يتجاوز 40 حرفًا." }, 400);
  const now = Date.now();
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return json({ error: "تعذر التحقق من مصدر الطلب." }, 400);
  const ipHash = toHex(await hmac(ip, env.SESSION_SECRET));
  const windowStart = Math.floor(now / 3600000) * 3600000;
  const rate = await env.DB.prepare(
    "INSERT INTO suggestion_rate_limits (ip_hash, window_start, request_count, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(ip_hash, window_start) DO UPDATE SET request_count = request_count + 1, updated_at = excluded.updated_at RETURNING request_count",
  ).bind(ipHash, windowStart, now).first();
  if (!rate || rate.request_count > 5) return json({ error: "وصلت إلى الحد المؤقت للاقتراحات. حاول لاحقًا." }, 429);
  await env.DB.prepare("INSERT INTO reader_suggestions (id, title, category, details, nickname, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)")
    .bind(randomHex(16), title, category, details, nickname || null, now).run();
  return json({ ok: true, message: "وصل اقتراحك، شكرًا لمساهمتك." }, 201);
}
async function adminSuggestions(request, env) {
  const auth = await requireAdmin(request, env); if (auth.error) return auth.error;
  const status = new URL(request.url).searchParams.get("status") || "pending";
  if (!["pending", "considering", "implemented", "rejected"].includes(status)) return json({ error: "حالة غير صالحة." }, 400);
  const rows = await env.DB.prepare("SELECT id, title, category, details, nickname, status, created_at FROM reader_suggestions WHERE status = ? ORDER BY created_at ASC LIMIT 100").bind(status).all();
  return json({ suggestions: rows.results, csrf: auth.session.csrf });
}
async function moderateSuggestion(request, env, id) {
  const auth = await requireAdmin(request, env, true); if (auth.error) return auth.error;
  if (!/^[a-f0-9]{32}$/.test(id)) return json({ error: "معرّف غير صالح." }, 400);
  if (request.method === "DELETE") {
    const result = await env.DB.prepare("DELETE FROM reader_suggestions WHERE id = ?").bind(id).run();
    return result.meta.changes ? json({ ok: true }) : json({ error: "الاقتراح غير موجود." }, 404);
  }
  const data = await readJson(request, 1024);
  if (!["considering", "implemented", "rejected"].includes(data?.status)) return json({ error: "حالة غير صالحة." }, 400);
  const result = await env.DB.prepare("UPDATE reader_suggestions SET status = ?, moderated_at = ? WHERE id = ?").bind(data.status, Date.now(), id).run();
  return result.meta.changes ? json({ ok: true }) : json({ error: "الاقتراح غير موجود." }, 404);
}


function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

async function submitReaderSubmission(request, env) {
  const data = await readJson(request, 65536);
  if (!data) return json({ error: "تعذر قراءة المشاركة." }, 400);
  if (typeof data.website === "string" && data.website.trim()) {
    return json({ ok: true, message: "وصلت مشاركتك، وستراجعها الإدارة قبل النشر." }, 201);
  }

  const bookTitle = typeof data.bookTitle === "string" ? data.bookTitle.trim() : "";
  const bookAuthor = typeof data.bookAuthor === "string" ? data.bookAuthor.trim() : "";
  const submissionType = typeof data.type === "string" ? data.type : "";
  const content = typeof data.content === "string" ? data.content.trim() : "";
  const nickname = typeof data.nickname === "string" ? data.nickname.trim() : "";
  const rating = data.rating === null || data.rating === "" || data.rating === undefined
    ? null : Number(data.rating);
  const recommendation = data.recommendation === null || data.recommendation === "" || data.recommendation === undefined
    ? null : data.recommendation;

  if (bookTitle.length < 1 || bookTitle.length > 160) {
    return json({ error: "عنوان الكتاب مطلوب ولا يمكن أن يتجاوز 160 حرفًا." }, 400);
  }
  if (bookAuthor.length < 1 || bookAuthor.length > 120) {
    return json({ error: "اسم المؤلف مطلوب ولا يمكن أن يتجاوز 120 حرفًا." }, 400);
  }
  if (!["review", "summary", "impression"].includes(submissionType)) {
    return json({ error: "نوع المشاركة غير صالح." }, 400);
  }
  const contentLength = [...content].length;
  if (contentLength < 80 || contentLength > 12000) {
    return json({ error: "نص المشاركة يجب أن يكون بين 80 و12000 حرف." }, 400);
  }
  if (nickname.length > 40) return json({ error: "الاسم لا يمكن أن يتجاوز 40 حرفًا." }, 400);
  if (submissionType === "review" && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
    return json({ error: "اختر تقييمًا من نجمة إلى خمس نجوم للمراجعة." }, 400);
  }
  if (submissionType !== "review" && rating !== null) {
    return json({ error: "التقييم مخصص لمراجعات الكتب." }, 400);
  }
  if (recommendation !== null && !["yes", "no", "unsure"].includes(recommendation)) {
    return json({ error: "قيمة التوصية غير صالحة." }, 400);
  }
  if (submissionType !== "review" && recommendation !== null) {
    return json({ error: "التوصية مخصصة لمراجعات الكتب." }, 400);
  }

  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return json({ error: "تعذر التحقق من مصدر الطلب." }, 400);
  const now = Date.now();
  const ipHash = toHex(await hmac(ip, env.SESSION_SECRET));
  const windowStart = Math.floor(now / 3600000) * 3600000;
  const rate = await env.LIBRARY_DB.prepare(
    "INSERT INTO reader_submission_rate_limits (ip_hash, window_start, request_count, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(ip_hash, window_start) DO UPDATE SET request_count = request_count + 1, updated_at = excluded.updated_at RETURNING request_count",
  ).bind(ipHash, windowStart, now).first();
  if (!rate || rate.request_count > 3) {
    return json({ error: "وصلت إلى الحد المؤقت للمشاركات. حاول لاحقًا." }, 429);
  }

  const id = randomHex(16);
  const slug = "reader-" + id.slice(0, 12);
  await env.LIBRARY_DB.prepare(
    "INSERT INTO reader_submissions (id, slug, book_title, book_author, submission_type, rating, recommendation, spoiler, content, nickname, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
  ).bind(
    id, slug, bookTitle, bookAuthor, submissionType, rating, recommendation,
    data.spoiler === true ? 1 : 0, content, nickname || null, now,
  ).run();

  return json({
    ok: true,
    message: "وصلت مشاركتك بنجاح. ستراجعها الإدارة قبل ظهورها في مكتبة القراء.",
  }, 201);
}

async function publicReaderLibrary(request, env) {
  const url = new URL(request.url);
  const type = url.searchParams.get("type") || "";
  const query = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 24));
  if (type && !["review", "summary", "impression"].includes(type)) {
    return json({ error: "نوع المشاركة غير صالح." }, 400);
  }
  const filters = ["status = 'approved'"];
  const values = [];
  if (type) {
    filters.push("submission_type = ?");
    values.push(type);
  }
  if (query) {
    filters.push("(instr(book_title, ?) > 0 OR instr(book_author, ?) > 0)");
    values.push(query, query);
  }
  const sql = "SELECT slug, book_title, book_author, submission_type, rating, recommendation, spoiler, substr(content, 1, 240) AS excerpt, nickname, published_at FROM reader_submissions WHERE " +
    filters.join(" AND ") + " ORDER BY published_at DESC, id DESC LIMIT ?";
  const rows = await env.LIBRARY_DB.prepare(sql).bind(...values, limit).all();
  return json({ submissions: rows.results }, 200, {
    "cache-control": "public, max-age=30, s-maxage=60",
  });
}

async function adminReaderSubmissions(request, env) {
  const auth = await requireAdmin(request, env);
  if (auth.error) return auth.error;
  const status = new URL(request.url).searchParams.get("status") || "pending";
  if (!["pending", "approved", "rejected"].includes(status)) {
    return json({ error: "حالة غير صالحة." }, 400);
  }
  const rows = await env.LIBRARY_DB.prepare(
    "SELECT id, slug, book_title, book_author, submission_type, rating, recommendation, spoiler, content, nickname, status, created_at, moderated_at, published_at FROM reader_submissions WHERE status = ? ORDER BY created_at ASC LIMIT 100",
  ).bind(status).all();
  return json({ submissions: rows.results, csrf: auth.session.csrf });
}

async function moderateReaderSubmission(request, env, id) {
  const auth = await requireAdmin(request, env, true);
  if (auth.error) return auth.error;
  if (!/^[a-f0-9]{32}$/.test(id)) return json({ error: "معرّف غير صالح." }, 400);
  if (request.method === "DELETE") {
    const result = await env.LIBRARY_DB.prepare(
      "DELETE FROM reader_submissions WHERE id = ?",
    ).bind(id).run();
    return result.meta.changes ? json({ ok: true }) : json({ error: "المشاركة غير موجودة." }, 404);
  }
  const data = await readJson(request, 1024);
  if (!["approved", "rejected"].includes(data?.status)) {
    return json({ error: "الحالة المطلوبة غير صالحة." }, 400);
  }
  const now = Date.now();
  const slug = "reader-" + id.slice(0, 12);
  const result = await env.LIBRARY_DB.prepare(
    "UPDATE reader_submissions SET status = ?, moderated_at = ?, published_at = CASE WHEN ? = 'approved' THEN ? ELSE NULL END, slug = CASE WHEN ? = 'approved' THEN COALESCE(slug, ?) ELSE slug END WHERE id = ?",
  ).bind(data.status, now, data.status, now, data.status, slug, id).run();
  return result.meta.changes ? json({ ok: true }) : json({ error: "المشاركة غير موجودة." }, 404);
}

async function readerSubmissionPage(request, env, slug) {
  const item = await env.LIBRARY_DB.prepare(
    "SELECT slug, book_title, book_author, submission_type, rating, recommendation, spoiler, content, nickname, published_at FROM reader_submissions WHERE slug = ? AND status = 'approved' LIMIT 1",
  ).bind(slug).first();
  if (!item) {
    return new Response(
      '<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>المشاركة غير موجودة</title><body><h1>هذه المشاركة غير متاحة.</h1><a href="https://xrayman0127-bit.github.io/">العودة إلى أصدقاء القراءة</a></body></html>',
      { status: 404, headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" } },
    );
  }
  const typeLabels = { review: "مراجعة كتاب", summary: "ملخص كتاب", impression: "انطباع قارئ" };
  const title = escapeHtml(item.book_title);
  const author = escapeHtml(item.book_author);
  const contributor = escapeHtml(item.nickname || "قارئ من أصدقاء القراءة");
  const description = escapeHtml(item.content.slice(0, 180));
  const content = escapeHtml(item.content);
  const typeLabel = typeLabels[item.submission_type] || "مشاركة قارئ";
  const rating = item.rating ? '<p class="rating" aria-label="التقييم ' + item.rating + ' من 5">' + "★".repeat(item.rating) + "☆".repeat(5 - item.rating) + " <span>" + item.rating + "/5</span></p>" : "";
  const spoiler = item.spoiler
    ? '<p class="spoiler">تنبيه: تتضمن هذه المشاركة حرقًا لبعض أحداث الكتاب.</p>' : "";
  const recommendationLabels = { yes: "ينصح به", no: "لا ينصح به", unsure: "لم يحدد رأيه" };
  const recommendation = item.recommendation
    ? '<p class="recommendation">التوصية: ' + recommendationLabels[item.recommendation] + "</p>" : "";
  const date = new Date(item.published_at || Date.now()).toLocaleDateString("ar", {
    year: "numeric", month: "long", day: "numeric",
  });
  const html = [
    '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="robots" content="index,follow">',
    '<meta name="description" content="' + description + '">',
    '<meta property="og:type" content="article"><meta property="og:site_name" content="أصدقاء القراءة">',
    '<meta property="og:title" content="' + title + ' — ' + typeLabel + '">',
    '<meta property="og:description" content="' + description + '">',
    '<meta property="og:url" content="' + escapeHtml(request.url) + '">',
    '<link rel="canonical" href="' + escapeHtml(request.url) + '">',
    '<title>' + title + ' — ' + typeLabel + ' | أصدقاء القراءة</title>',
    '<style>',
    ':root{color-scheme:dark;--bg:#0b1c1b;--surface:#122927;--text:#f1eee5;--muted:#b7c6bf;--border:#31504a;--accent:#d9a441}',
    '*{box-sizing:border-box}body{margin:0;padding:32px 16px 60px;background:var(--bg);color:var(--text);font-family:system-ui,sans-serif;line-height:1.95}',
    'main{width:min(100%,820px);margin:auto}.brand{color:var(--accent);font-weight:700;text-decoration:none}',
    'article{margin-top:28px;padding:clamp(20px,5vw,42px);border:1px solid var(--border);border-radius:20px;background:var(--surface)}',
    '.eyebrow,.meta{color:var(--muted);font-size:.9rem}.meta{display:flex;flex-wrap:wrap;gap:8px 18px;margin:12px 0 24px}',
    'h1{font-size:clamp(1.8rem,6vw,2.8rem);line-height:1.35;margin:10px 0}.content{white-space:pre-wrap;overflow-wrap:anywhere;font-size:1.05rem}',
    '.rating{color:var(--accent);font-size:1.2rem}.rating span{color:var(--muted);font-size:.85rem}',
    '.spoiler{padding:10px 14px;border-right:3px solid var(--accent);background:#2a3025;color:#f2d89b}',
    '.recommendation{color:var(--muted)}.back{display:inline-block;margin-top:24px;color:var(--accent)}',
    '</style></head><body><main><a class="brand" href="https://xrayman0127-bit.github.io/">أصدقاء القراءة</a>',
    '<article><span class="eyebrow">' + typeLabel + '</span><h1>' + title + '</h1>',
    '<div class="meta"><span>المؤلف: ' + author + '</span><span>المساهم: ' + contributor + '</span><time>' + escapeHtml(date) + '</time></div>',
    rating, spoiler, recommendation, '<div class="content">' + content + '</div></article>',
    '<a class="back" href="https://xrayman0127-bit.github.io/">العودة إلى المدونة</a></main></body></html>',
  ].join("");
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=0, s-maxage=60",
      "x-content-type-options": "nosniff",
      "referrer-policy": "strict-origin-when-cross-origin",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

async function adminComments(request, env) {
  const auth = await requireAdmin(request, env);
  if (auth.error) return auth.error;
  const status = new URL(request.url).searchParams.get("status") || "pending";
  if (!["pending", "approved", "rejected"].includes(status)) return json({ error: "حالة غير صالحة." }, 400);
  const rows = await env.DB.prepare(
    "SELECT id, article_path, nickname, body, status, created_at FROM comments WHERE status = ? ORDER BY created_at ASC LIMIT 100",
  ).bind(status).all();
  return json({ comments: rows.results, csrf: auth.session.csrf });
}

async function moderateComment(request, env, id) {
  const auth = await requireAdmin(request, env, true);
  if (auth.error) return auth.error;
  if (!/^[a-f0-9]{32}$/.test(id)) return json({ error: "معرّف غير صالح." }, 400);
  if (request.method === "DELETE") {
    const result = await env.DB.prepare("DELETE FROM comments WHERE id = ?").bind(id).run();
    return result.meta.changes ? json({ ok: true }) : json({ error: "التعليق غير موجود." }, 404);
  }
  const data = await readJson(request, 1024);
  if (!["approved", "rejected"].includes(data?.status)) return json({ error: "حالة غير صالحة." }, 400);
  const result = await env.DB.prepare(
    "UPDATE comments SET status = ?, moderated_at = ? WHERE id = ?",
  ).bind(data.status, Date.now(), id).run();
  return result.meta.changes ? json({ ok: true }) : json({ error: "التعليق غير موجود." }, 404);
}

async function serveAdminAsset(request, env) {
  const response = await env.ASSETS.fetch(request);
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("content-security-policy", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (path === "/admin" || path === "/admin/") return Response.redirect(new URL("/admin.html", request.url), 302);
  if (["/admin.html", "/admin.js", "/library-admin.html", "/library-admin.js"].includes(path) && env.ASSETS) {
    return serveAdminAsset(request, env);
  }
  if (path === "/api/health" && request.method === "GET") {
    try {
      const database = await env.DB.prepare(
        "SELECT COUNT(*) AS tables_count FROM sqlite_master WHERE type = 'table' AND name IN ('comments', 'comment_challenges', 'admin_sessions', 'reader_suggestions', 'suggestion_rate_limits')",
      ).first();
      const library = await env.LIBRARY_DB.prepare(
        "SELECT COUNT(*) AS tables_count FROM sqlite_master WHERE type = 'table' AND name IN ('reader_submissions', 'reader_submission_rate_limits')",
      ).first();
      if (database?.tables_count !== 5 || library?.tables_count !== 2) throw new Error("D1 schema health check failed");
      return json({ name: "reading-friends-comments", status: "ok", database: "ok", library_database: "ok", version: "1.1.0" });
    } catch {
      return json({ name: "reading-friends-comments", status: "degraded", database: "unavailable", version: "1.0.0" }, 503);
    }
  }
  if (path === "/api/challenge" && request.method === "GET") return issueChallenge(request, env);
  if (path === "/api/comments" && request.method === "GET") return listComments(request, env);
  if (path === "/api/comments" && request.method === "POST") return submitComment(request, env);
  if (path === "/api/suggestions" && request.method === "POST") return submitSuggestion(request, env);
  if (path === "/api/library/submissions" && request.method === "POST") return submitReaderSubmission(request, env);
  if (path === "/api/library" && request.method === "GET") return publicReaderLibrary(request, env);
  if (path === "/api/admin/library/submissions" && request.method === "GET") return adminReaderSubmissions(request, env);
  const libraryAdminMatch = path.match(/^\/api\/admin\/library\/submissions\/([a-f0-9]{32})$/);
  if (libraryAdminMatch && (request.method === "PATCH" || request.method === "DELETE")) return moderateReaderSubmission(request, env, libraryAdminMatch[1]);
  const libraryPageMatch = path.match(/^\/library\/(reader-[a-f0-9]{12})\/?$/);
  if (libraryPageMatch && request.method === "GET") return readerSubmissionPage(request, env, libraryPageMatch[1]);
  if (path === "/api/admin/login" && request.method === "POST") return adminLogin(request, env);
  if (path === "/api/admin/comments" && request.method === "GET") return adminComments(request, env);
  if (path === "/api/admin/suggestions" && request.method === "GET") return adminSuggestions(request, env);
  const suggestionMatch = path.match(/^\/api\/admin\/suggestions\/([a-f0-9]{32})$/);
  if (suggestionMatch && (request.method === "PATCH" || request.method === "DELETE")) return moderateSuggestion(request, env, suggestionMatch[1]);
  const match = path.match(/^\/api\/admin\/comments\/([a-f0-9]{32})$/);
  if (match && (request.method === "PATCH" || request.method === "DELETE")) return moderateComment(request, env, match[1]);
  if (path === "/api/admin/logout" && request.method === "POST") {
    const auth = await requireAdmin(request, env, true);
    if (auth.error) return auth.error;
    await env.DB.prepare("DELETE FROM admin_sessions WHERE id = ?").bind(auth.session.id).run();
    return json({ ok: true }, 200, { "set-cookie": SESSION_COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0" });
  }
  return json({ error: "المسار غير موجود." }, 404);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    const requestOrigin = request.headers.get("Origin");
    if (requestOrigin && requestOrigin !== new URL(request.url).origin && !cors["access-control-allow-origin"]) {
      return json({ error: "مصدر الطلب غير مسموح." }, 403);
    }
    try {
      return withCors(await handle(request, env), cors);
    } catch (error) {
      console.error("Reading Friends Worker request failed:", error instanceof Error ? error.message : "unknown error");
      return withCors(json({ error: "حدث خطأ داخلي. حاول لاحقًا." }, 500), cors);
    }
  },
  async scheduled(_controller, env) {
    const now = Date.now();
    await Promise.all([
      env.DB.batch([
        env.DB.prepare("DELETE FROM comment_challenges WHERE expires_at < ?").bind(now),
        env.DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(now),
        env.DB.prepare("DELETE FROM suggestion_rate_limits WHERE window_start < ?").bind(now - 86400000),
      ]),
      env.LIBRARY_DB.prepare("DELETE FROM reader_submission_rate_limits WHERE window_start < ?")
        .bind(now - 86400000).run(),
    ]);
  },
};
