(() => {
  const login = document.querySelector("#login");
  const app = document.querySelector("#app");
  const form = document.querySelector("#login-form");
  const password = document.querySelector("#password");
  const loginButton = document.querySelector("#login-button");
  const loginMessage = document.querySelector("#login-message");
  const filter = document.querySelector("#filter");
  const refresh = document.querySelector("#refresh");
  const logout = document.querySelector("#logout");
  const items = document.querySelector("#items");
  const message = document.querySelector("#message");
  let csrf = "";

  const say = (node, value) => { node.textContent = value || ""; };
  const make = (tag, className, value) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const button = (label, className, action) => {
    const node = make("button", className, label);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  };

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (csrf && options.method && options.method !== "GET") {
      headers.set("X-CSRF-Token", csrf);
    }
    const response = await fetch(path, {
      ...options,
      headers,
      credentials: "same-origin",
    });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) {
      const error = new Error(data.error || "تعذر تنفيذ الطلب.");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showLogin() {
    csrf = "";
    app.hidden = true;
    login.hidden = false;
    password.value = "";
  }

  function typeLabel(type) {
    return ({ review: "مراجعة كتاب", summary: "ملخص كتاب", impression: "انطباع قارئ" })[type] || type;
  }

  async function load() {
    refresh.disabled = true;
    say(message, "جارٍ تحميل المشاركات…");
    try {
      const data = await api("/api/admin/library/submissions?status=" + encodeURIComponent(filter.value));
      csrf = data.csrf || csrf;
      items.replaceChildren();
      const rows = Array.isArray(data.submissions) ? data.submissions : [];
      if (!rows.length) {
        items.append(make("p", "empty", "لا توجد مشاركات في هذه الحالة."));
      }
      for (const item of rows) {
        const card = make("article", "item");
        const meta = make("div", "meta");
        const date = make("time");
        const stamp = Number(item.created_at);
        if (Number.isFinite(stamp)) {
          date.dateTime = new Date(stamp).toISOString();
          date.textContent = new Date(stamp).toLocaleString("ar");
        }
        meta.append(date, make("span", "", typeLabel(item.submission_type)));
        meta.append(make("span", "", item.nickname || "دون اسم"));
        card.append(meta);
        card.append(make("h2", "", item.book_title));
        card.append(make("p", "book-meta", "المؤلف: " + item.book_author));
        if (item.rating) card.append(make("p", "rating", "التقييم: " + "★".repeat(item.rating) + "☆".repeat(5 - item.rating)));
        if (item.recommendation) {
          const labels = { yes: "ينصح به", no: "لا ينصح به", unsure: "لم يحدد رأيه" };
          card.append(make("p", "book-meta", "التوصية: " + (labels[item.recommendation] || item.recommendation)));
        }
        if (item.spoiler) card.append(make("p", "notice", "تنبيه: تتضمن المشاركة حرقًا لبعض أحداث الكتاب."));
        card.append(make("p", "content", item.content));
        const actions = make("div", "actions");
        if (item.status !== "approved") {
          actions.append(button("موافقة ونشر", "", () => change(item.id, "approved")));
        }
        if (item.status !== "rejected") {
          actions.append(button("رفض", "danger", () => change(item.id, "rejected")));
        }
        if (item.status === "approved" && item.slug) {
          const link = make("a", "", "فتح الصفحة المنشورة");
          link.href = location.origin + "/library/" + encodeURIComponent(item.slug);
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          actions.append(link);
        }
        actions.append(button("حذف نهائي", "danger", () => remove(item.id)));
        card.append(actions);
        items.append(card);
      }
      say(message, "عدد المشاركات المعروضة: " + rows.length);
    } catch (error) {
      if (error.status === 401) showLogin();
      say(message, error.message);
    } finally {
      refresh.disabled = false;
    }
  }

  async function change(id, status) {
    try {
      await api("/api/admin/library/submissions/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      say(message, status === "approved" ? "تم نشر المشاركة." : "تم رفض المشاركة.");
      await load();
    } catch (error) {
      say(message, error.message);
    }
  }

  async function remove(id) {
    if (!confirm("هل تريد حذف المشاركة نهائيًا؟ لا يمكن التراجع عن هذا الإجراء.")) return;
    try {
      await api("/api/admin/library/submissions/" + encodeURIComponent(id), { method: "DELETE" });
      say(message, "تم حذف المشاركة.");
      await load();
    } catch (error) {
      say(message, error.message);
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    loginButton.disabled = true;
    say(loginMessage, "جارٍ التحقق…");
    try {
      const data = await api("/api/admin/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: password.value }),
      });
      csrf = data.csrf || "";
      password.value = "";
      login.hidden = true;
      app.hidden = false;
      await load();
    } catch (error) {
      say(loginMessage, error.message);
    } finally {
      loginButton.disabled = false;
    }
  });

  filter.addEventListener("change", load);
  refresh.addEventListener("click", load);
  logout.addEventListener("click", async () => {
    try {
      await api("/api/admin/logout", { method: "POST" });
      say(loginMessage, "تم تسجيل الخروج.");
    } catch (error) {
      say(loginMessage, error.message);
    }
    showLogin();
  });

  api("/api/admin/library/submissions?status=pending")
    .then((data) => {
      csrf = data.csrf || "";
      login.hidden = true;
      app.hidden = false;
      load();
    })
    .catch(showLogin);
})();
