import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { webcrypto } from "node:crypto";

globalThis.crypto ??= webcrypto;

function makeEnv() {
  const statements = [];
  const sessions = new Map();
  const rateCounts = new Map();
  const suggestions = new Map();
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
  return {
    env: { DB, ALLOWED_ORIGIN: "https://xrayman0127-bit.github.io", POW_DIFFICULTY: "10" },
    statements,
    sessions,
    rateCounts,
    suggestions,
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
    version: "1.0.0",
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
