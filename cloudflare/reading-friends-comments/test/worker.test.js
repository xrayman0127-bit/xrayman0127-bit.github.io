import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { webcrypto } from "node:crypto";

globalThis.crypto ??= webcrypto;

async function hmacHex(value, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function makeEnv() {
  const statements = [];
  const sessions = new Map();
  const rateCounts = new Map();
  const suggestions = new Map();
  const libraryStatements = [];
  const librarySubmissions = new Map();
  const libraryRateCounts = new Map();
  const DB = {
    prepare(sql) {
      const statement = {
        first: async () => sql.includes("sqlite_master") ? { tables_count: 5 } : null,
        bind(...values) {
          statements.push({ sql, values });
          return {
            sql,
            values,
            run: async () => {
              if (sql.includes("INSERT INTO reader_suggestions")) {
                suggestions.set(values[0], { id: values[0], title: values[1], category: values[2], details: values[3], nickname: values[4], status: "pending", created_at: values[5] });
              }
              if (sql.includes("DELETE FROM reader_suggestions")) suggestions.delete(values[0]);
              if (sql.includes("UPDATE reader_suggestions")) {
                const item = suggestions.get(values[2]);
                if (item) { item.status = values[0]; item.moderated_at = values[1]; }
              }
              if (sql.includes("INSERT INTO admin_sessions")) {
                sessions.set(values[0], { csrf_token: values[1], expires_at: values[2] });
              }
              if (sql.includes("DELETE FROM admin_sessions")) sessions.delete(values[0]);
              return { meta: { changes: 1 } };
            },
            first: async () => {
              if (sql.includes("RETURNING request_count")) {
                const key = values[0] + ":" + values[1];
                const count = (rateCounts.get(key) || 0) + 1;
                rateCounts.set(key, count);
                return { request_count: count };
              }
              return sql.includes("SELECT csrf_token, expires_at") ? sessions.get(values[0]) || null : null;
            },
            all: async () => ({
              results: sql.includes("FROM comments WHERE article_path")
                ? [
                    { id: "b".repeat(32), nickname: "قارئ", body: "تعليق أحدث", created_at: 2000 },
                    { id: "a".repeat(32), nickname: "قارئ آخر", body: "تعليق أقدم", created_at: 1000 },
                  ]
                : sql.includes("FROM reader_suggestions")
                  ? [...suggestions.values()].filter((item) => item.status === values[0])
                  : [],
            }),
          };
        },
      };
      return statement;
    },
    batch: async (items) => items.map(() => ({ meta: { changes: 1 } })),
  };
  const LIBRARY_DB = {
    prepare(sql) {
      return {
        first: async () => sql.includes("sqlite_master") ? { tables_count: 2 } : null,
        bind(...values) {
          libraryStatements.push({ sql, values });
          return {
            sql,
            values,
            first: async () => {
              if (sql.includes("sqlite_master")) return { tables_count: 2 };
              if (sql.includes("RETURNING request_count")) {
                const key = values[0] + ":" + values[1];
                const count = (libraryRateCounts.get(key) || 0) + 1;
                libraryRateCounts.set(key, count);
                return { request_count: count };
              }
              if (sql.includes("FROM reader_submissions WHERE slug")) {
                return [...librarySubmissions.values()].find(
                  (item) => item.slug === values[0] && item.status === "approved",
                ) || null;
              }
              return null;
            },
            run: async () => {
              if (sql.includes("INSERT INTO reader_submissions")) {
                librarySubmissions.set(values[0], {
                  id: values[0], slug: values[1], book_title: values[2], book_author: values[3],
                  submission_type: values[4], rating: values[5], recommendation: values[6],
                  spoiler: values[7], content: values[8], nickname: values[9],
                  status: "pending", created_at: values[10], published_at: null,
                });
                return { meta: { changes: 1 } };
              }
              if (sql.includes("UPDATE reader_submissions")) {
                const item = librarySubmissions.get(values[6]);
                if (!item) return { meta: { changes: 0 } };
                item.status = values[0];
                item.moderated_at = values[1];
                item.published_at = values[2] === "approved" ? values[3] : null;
                if (values[4] === "approved") item.slug = item.slug || values[5];
                return { meta: { changes: 1 } };
              }
              if (sql.includes("DELETE FROM reader_submissions")) {
                const existed = librarySubmissions.delete(values[0]);
                return { meta: { changes: existed ? 1 : 0 } };
              }
              return { meta: { changes: 1 } };
            },
            all: async () => {
              const rows = [...librarySubmissions.values()];
              if (sql.includes("FROM reader_submissions")) {
                if (sql.includes("status = 'approved'")) {
                  return { results: rows.filter((item) => item.status === "approved").slice(0, values[values.length - 1]) };
                }
                return { results: rows.filter((item) => item.status === values[0]).slice(0, 100) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
  return {
    env: { DB, LIBRARY_DB, ALLOWED_ORIGIN: "https://xrayman0127-bit.github.io", POW_DIFFICULTY: "10", SESSION_SECRET: "c".repeat(64) },
    statements,
    sessions,
    rateCounts,
    suggestions,
    libraryStatements,
    librarySubmissions,
    libraryRateCounts,
  };
}

test("health endpoint verifies service identity and D1 availability", async () => {
  const { env, statements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/health"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    name: "reading-friends-comments",
    status: "ok",
    database: "ok",
    library_database: "ok",
    version: "1.1.0",
  });
  assert.equal(statements.length, 0);
});

test("rejects requests from an origin outside the allowlist", async () => {
  const { env } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/health", {
    headers: { Origin: "https://evil.example" },
  }), env);
  assert.equal(response.status, 403);
});

test("challenge endpoint rejects malformed article paths", async () => {
  const { env, statements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/challenge?path=not-a-path"), env);
  assert.equal(response.status, 400);
  assert.equal(statements.length, 0);
});

test("challenge endpoint issues a short-lived challenge for a valid article path", async () => {
  const { env, statements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/challenge?path=%2Fposts%2Ffirst-book%2F"), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.match(body.id, /^[a-f0-9]{32}$/);
  assert.match(body.nonce, /^[a-f0-9]{48}$/);
  assert.equal(body.difficulty, 10);
  assert.equal(body.expiresIn, 180);
  assert.equal(statements.length, 2);
});

test("public comments endpoint rejects an invalid article path", async () => {
  const { env, statements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/comments?path=bad"), env);
  assert.equal(response.status, 400);
  assert.equal(statements.length, 0);
});

test("comment submission validates input before database writes", async () => {
  const { env, statements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/comments", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ articlePath: "/posts/a/", nickname: "A", body: "Hi" }),
  }), env);
  assert.equal(response.status, 400);
  assert.equal(statements.length, 0);
});

test("scheduled cleanup removes expired challenges and admin sessions", async () => {
  const { env, statements } = makeEnv();
  await worker.scheduled({}, env, {});
  assert.equal(statements.length, 3);
  assert.match(statements[0].sql, /DELETE FROM comment_challenges WHERE expires_at/);
  assert.match(statements[1].sql, /DELETE FROM admin_sessions WHERE expires_at/);
  assert.match(statements[2].sql, /DELETE FROM suggestion_rate_limits WHERE window_start/);
});

test("admin login creates a signed, revocable session without returning secrets", async () => {
  const { env, statements, sessions } = makeEnv();
  env.ADMIN_PASSWORD = "a".repeat(32);
  env.SESSION_SECRET = "b".repeat(64);
  const response = await worker.fetch(new Request("https://api.example/api/admin/login", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.7" },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  }), env);
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(typeof body.csrf, "string");
  assert.equal(body.csrf.length, 48);
  assert.equal(JSON.stringify(body).includes(env.ADMIN_PASSWORD), false);
  const cookie = (response.headers.get("set-cookie") || "").split(";")[0];
  assert.match(cookie, /^__Host-rf_admin=/);
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /SameSite=Strict/);
  assert.equal(sessions.size, 1);
  assert.ok(statements.some((entry) => entry.sql.includes("INSERT INTO admin_sessions")));

  const queue = await worker.fetch(new Request("https://api.example/api/admin/comments?status=pending", {
    headers: { cookie },
  }), env);
  const queueData = await queue.json();
  assert.equal(queue.status, 200);
  assert.equal(queueData.csrf, body.csrf);

  const logout = await worker.fetch(new Request("https://api.example/api/admin/logout", {
    method: "POST",
    headers: { cookie, "x-csrf-token": body.csrf },
  }), env);
  assert.equal(logout.status, 200);
  assert.equal(sessions.size, 0);

  const revoked = await worker.fetch(new Request("https://api.example/api/admin/comments?status=pending", {
    headers: { cookie },
  }), env);
  assert.equal(revoked.status, 401);
});

test("public comment pagination returns a stable base64url cursor", async () => {
  const { env } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/comments?path=%2Fposts%2Ftest%2F&limit=1"), env);
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.comments.length, 1);
  assert.ok(data.nextCursor);
  const normalized = data.nextCursor.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  assert.equal(decoded, "2000:" + "b".repeat(32));
});

test("public comment pagination accepts a generated cursor and rejects malformed cursors", async () => {
  const { env, statements } = makeEnv();
  const cursor = Buffer.from("2000:" + "b".repeat(32)).toString("base64url");
  const response = await worker.fetch(new Request(
    "https://api.example/api/comments?path=%2Fposts%2Ftest%2F&limit=1&before=" + cursor,
  ), env);
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  const paginatedQuery = statements.find((entry) => entry.sql.includes("created_at < ?"));
  assert.ok(paginatedQuery);
  assert.deepEqual(paginatedQuery.values, ["/posts/test/", 2000, 2000, "b".repeat(32), 2]);

  const invalidEnv = makeEnv().env;
  const invalid = await worker.fetch(new Request(
    "https://api.example/api/comments?path=%2Fposts%2Ftest%2F&before=" + Buffer.from("not-a-cursor").toString("base64url"),
  ), invalidEnv);
  assert.equal(invalid.status, 400);
});

test("reader suggestions reject invalid input before touching D1", async () => {
  const { env, statements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/suggestions", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.8" },
    body: JSON.stringify({ title: "فكرة", category: "invalid", details: "اقتراح فعالية للقراء" }),
  }), env);
  assert.equal(response.status, 400);
  assert.equal(statements.length, 0);
});

test("reader suggestions accept valid data and enforce a persistent per-IP limit", async () => {
  const { env, statements, rateCounts, suggestions } = makeEnv();
  const submit = () => worker.fetch(new Request("https://api.example/api/suggestions", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.8" },
    body: JSON.stringify({ title: "اقتراح لقاء قراءة", category: "events", details: "تنظيم لقاء شهري لمناقشة كتاب اختاره الأعضاء", nickname: "قارئ" }),
  }), env);
  for (let i = 0; i < 5; i++) {
    const response = await submit();
    assert.equal(response.status, 201);
    assert.equal((await response.json()).ok, true);
  }
  const blocked = await submit();
  assert.equal(blocked.status, 429);
  assert.equal(suggestions.size, 5);
  assert.equal([...rateCounts.values()][0], 6);
  const suggestionRateWrite = statements.find((entry) => entry.sql.includes("suggestion_rate_limits"));
  assert.equal(suggestionRateWrite.values[0], await hmacHex("198.51.100.8", env.SESSION_SECRET));
  assert.equal(statements.filter((entry) => entry.sql.includes("INSERT INTO reader_suggestions")).length, 5);
});

test("reader suggestion moderation requires a valid admin session and CSRF token", async () => {
  const { env, suggestions } = makeEnv();
  env.ADMIN_PASSWORD = "a".repeat(32);
  env.SESSION_SECRET = "b".repeat(64);
  const login = await worker.fetch(new Request("https://api.example/api/admin/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  }), env);
  const loginData = await login.json();
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
  const submit = await worker.fetch(new Request("https://api.example/api/suggestions", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.9" },
    body: JSON.stringify({ title: "اقتراح كتاب", category: "books", details: "قراءة رواية ومناقشتها في المجموعة" }),
  }), env);
  assert.equal(submit.status, 201);
  const [id] = suggestions.keys();
  const unauthorized = await worker.fetch(new Request("https://api.example/api/admin/suggestions/" + id, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie, "x-csrf-token": "wrong" },
    body: JSON.stringify({ status: "implemented" }),
  }), env);
  assert.equal(unauthorized.status, 403);
  const update = await worker.fetch(new Request("https://api.example/api/admin/suggestions/" + id, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie, "x-csrf-token": loginData.csrf },
    body: JSON.stringify({ status: "implemented" }),
  }), env);
  assert.equal(update.status, 200);
  assert.equal(suggestions.get(id).status, "implemented");
  const queue = await worker.fetch(new Request("https://api.example/api/admin/suggestions?status=implemented", { headers: { cookie } }), env);
  assert.equal(queue.status, 200);
  assert.equal((await queue.json()).suggestions.length, 1);
});

test("Reader Library rejects invalid submissions before writing to its D1 database", async () => {
  const { env, libraryStatements } = makeEnv();
  const response = await worker.fetch(new Request("https://api.example/api/library/submissions", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.30" },
    body: JSON.stringify({
      bookTitle: "كتاب",
      bookAuthor: "مؤلف",
      type: "review",
      rating: 7,
      content: "نص قصير",
    }),
  }), env);
  assert.equal(response.status, 400);
  assert.equal(libraryStatements.length, 0);
});

test("Reader Library stores submissions as pending and limits each hashed source to three per hour", async () => {
  const { env, libraryStatements, librarySubmissions, libraryRateCounts } = makeEnv();
  const ip = "198.51.100.31";
  const submit = () => worker.fetch(new Request("https://api.example/api/library/submissions", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify({
      bookTitle: "كتاب تجريبي",
      bookAuthor: "مؤلف تجريبي",
      type: "review",
      rating: 4,
      recommendation: "yes",
      spoiler: true,
      nickname: "قارئ",
      content: "مراجعة تجريبية طويلة بما يكفي لتجاوز الحد الأدنى المطلوب في نموذج المشاركة. ".repeat(2),
      website: "",
    }),
  }), env);
  for (let i = 0; i < 3; i++) assert.equal((await submit()).status, 201);
  assert.equal((await submit()).status, 429);
  assert.equal(librarySubmissions.size, 3);
  assert.equal([...libraryRateCounts.values()][0], 4);
  const rateWrite = libraryStatements.find((entry) => entry.sql.includes("reader_submission_rate_limits"));
  assert.equal(rateWrite.values[0].length, 64);
  assert.equal(rateWrite.values[0], await hmacHex(ip, env.SESSION_SECRET));
  assert.notEqual(rateWrite.values[0], ip);
  assert.equal([...librarySubmissions.values()][0].status, "pending");
});

test("Reader Library moderation publishes only approved submissions and escapes public HTML", async () => {
  const { env, librarySubmissions } = makeEnv();
  env.ADMIN_PASSWORD = "a".repeat(32);
  env.SESSION_SECRET = "b".repeat(64);
  const content = ("<script>alert('x')</script> نص مراجعة تجريبية طويلة. ").repeat(3);
  const submit = await worker.fetch(new Request("https://api.example/api/library/submissions", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.32" },
    body: JSON.stringify({
      bookTitle: "كتاب آمن",
      bookAuthor: "مؤلف آمن",
      type: "review",
      rating: 5,
      content,
    }),
  }), env);
  assert.equal(submit.status, 201);
  const [id] = librarySubmissions.keys();

  const login = await worker.fetch(new Request("https://api.example/api/admin/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  }), env);
  const loginData = await login.json();
  const cookie = (login.headers.get("set-cookie") || "").split(";")[0];

  const pending = await worker.fetch(new Request("https://api.example/api/admin/library/submissions?status=pending", {
    headers: { cookie },
  }), env);
  assert.equal(pending.status, 200);
  assert.equal((await pending.json()).submissions.length, 1);

  const publicBefore = await worker.fetch(new Request("https://api.example/api/library"), env);
  assert.equal((await publicBefore.json()).submissions.length, 0);

  const approve = await worker.fetch(new Request("https://api.example/api/admin/library/submissions/" + id, {
    method: "PATCH",
    headers: { cookie, "x-csrf-token": loginData.csrf, "content-type": "application/json" },
    body: JSON.stringify({ status: "approved" }),
  }), env);
  assert.equal(approve.status, 200);
  const item = librarySubmissions.get(id);
  assert.equal(item.status, "approved");
  assert.match(item.slug, /^reader-[a-f0-9]{12}$/);

  const publicAfter = await worker.fetch(new Request("https://api.example/api/library"), env);
  const publicData = await publicAfter.json();
  assert.equal(publicData.submissions.length, 1);
  assert.equal(publicData.submissions[0].slug, item.slug);

  const searchResponse = await worker.fetch(new Request("https://api.example/api/library?q=" + encodeURIComponent("كتاب آمن")), env);
  const searchData = await searchResponse.json();
  assert.equal(searchResponse.status, 200);
  assert.equal(searchData.submissions[0].slug, item.slug);

  const page = await worker.fetch(new Request("https://api.example/library/" + item.slug), env);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.includes("&lt;script&gt;"));
  assert.equal(html.includes("<script>alert('x')</script>"), false);
});

test("Reader Library admin assets receive restrictive no-store security headers", async () => {
  const { env } = makeEnv();
  env.ASSETS = {
    fetch: async () => new Response("library admin", {
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
  };
  const response = await worker.fetch(new Request("https://api.example/library-admin.html"), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "library admin");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.match(response.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
});
