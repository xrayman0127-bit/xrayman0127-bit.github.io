const encoder = new TextEncoder();

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, "0")).join("");
}

function hasLeadingZeroBits(bytes, bits) {
  const fullBytes = Math.floor(bits / 8);
  const remainingBits = bits % 8;
  for (let i = 0; i < fullBytes; i += 1) {
    if (bytes[i] !== 0) return false;
  }
  return remainingBits === 0 || (bytes[fullBytes] >> (8 - remainingBits)) === 0;
}

async function solveChallenge(nonce, difficulty) {
  for (let counter = 0; counter < 2000000; counter += 1) {
    const digest = await crypto.subtle.digest("SHA-256", encoder.encode(nonce + ":" + counter));
    const bytes = new Uint8Array(digest);
    if (hasLeadingZeroBits(bytes, difficulty)) {
      return { counter: String(counter), proof: hex(bytes) };
    }
  }
  throw new Error("تعذر إكمال التحقق. حاول مرة أخرى.");
}

async function requestJson(url, options) {
  const response = await fetch(url, options);
  let payload;
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || "تعذر الاتصال بالخادم.");
  return payload;
}

function init(root) {
  if (root.dataset.rfReady === "true") return;
  root.dataset.rfReady = "true";

  const api = root.dataset.api.replace(/\/$/, "");
  const articlePath = root.dataset.articlePath;
  const status = node("p", "rf-message", "جارٍ تحميل التعليقات…");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const toolbar = node("div", "rf-toolbar");
  const count = node("span", "", "التعليقات المنشورة");
  toolbar.append(count);
  const list = node("div", "rf-list");
  const moreWrap = node("div", "rf-more-wrap");
  const moreButton = node("button", "rf-more", "عرض المزيد");
  moreButton.type = "button";
  moreWrap.append(moreButton);

  const formWrap = node("section", "rf-form-wrap");
  const formTitle = node("h3", "rf-form-title", "أضف تعليقك");
  const form = node("form", "rf-form");
  form.noValidate = false;

  const nameField = node("div", "rf-field");
  const nameLabel = node("label", "", "الاسم");
  const nameInput = node("input");
  nameInput.name = "nickname";
  nameInput.type = "text";
  nameInput.required = true;
  nameInput.minLength = 2;
  nameInput.maxLength = 40;
  nameInput.autocomplete = "name";
  nameInput.placeholder = "كيف نُناديك؟";
  nameLabel.htmlFor = "rf-nickname";
  nameInput.id = "rf-nickname";
  nameField.append(nameLabel, nameInput);

  const bodyField = node("div", "rf-field");
  const bodyLabel = node("label", "", "التعليق");
  const bodyInput = node("textarea");
  bodyInput.name = "body";
  bodyInput.required = true;
  bodyInput.minLength = 3;
  bodyInput.maxLength = 2000;
  bodyInput.rows = 4;
  bodyInput.placeholder = "شاركنا رأيك حول المقال…";
  bodyLabel.htmlFor = "rf-comment-body";
  bodyInput.id = "rf-comment-body";
  bodyField.append(bodyLabel, bodyInput);

  const trapField = node("div", "rf-honeypot");
  const trapLabel = node("label", "", "اترك هذا الحقل فارغًا");
  const trapInput = node("input");
  trapInput.name = "website";
  trapInput.type = "text";
  trapInput.tabIndex = -1;
  trapInput.autocomplete = "off";
  trapInput.setAttribute("aria-hidden", "true");
  trapField.append(trapLabel, trapInput);

  const submit = node("button", "rf-submit", "إرسال التعليق");
  submit.type = "submit";
  form.append(nameField, bodyField, trapField, submit);
  formWrap.append(formTitle, form);

  let nextCursor = null;
  let loadingMore = false;

  async function loadComments(append = false) {
    if (loadingMore) return;
    loadingMore = true;
    moreButton.disabled = true;
    if (!append) {
      list.replaceChildren();
      moreWrap.hidden = true;
      status.textContent = "جارٍ تحميل التعليقات…";
      if (!status.isConnected) root.insertBefore(status, toolbar);
    }
    try {
      const params = new URLSearchParams({ path: articlePath, limit: "20" });
      if (append && nextCursor) params.set("before", nextCursor);
      const data = await requestJson(api + "/api/comments?" + params.toString());
      const comments = Array.isArray(data.comments) ? data.comments : [];
      if (!append && comments.length === 0) {
        status.textContent = "لا توجد تعليقات منشورة بعد. كن أول من يشارك رأيه.";
        status.className = "rf-empty";
      } else {
        status.remove();
      }
      for (const comment of comments) {
        const card = node("article", "rf-comment");
        const head = node("div", "rf-comment-head");
        head.append(node("span", "rf-name", comment.nickname || "قارئ"));
        const date = node("time", "rf-date");
        const timestamp = Number(comment.created_at);
        if (Number.isFinite(timestamp)) {
          date.dateTime = new Date(timestamp).toISOString();
          date.textContent = new Date(timestamp).toLocaleString("ar");
        }
        head.append(date);
        card.append(head, node("p", "rf-body", comment.body || ""));
        list.append(card);
      }
      nextCursor = data.nextCursor || null;
      moreWrap.hidden = !nextCursor;
      count.textContent = comments.length ? "التعليقات المنشورة" : "مساحة للحوار الهادئ";
      if (!append && comments.length === 0 && !status.isConnected) root.insertBefore(status, toolbar);
    } catch (error) {
      if (!append) {
        status.textContent = error.message || "تعذر تحميل التعليقات. حاول تحديث الصفحة.";
        status.className = "rf-message";
        if (!status.isConnected) root.insertBefore(status, toolbar);
      }
    } finally {
      loadingMore = false;
      moreButton.disabled = false;
    }
  }

  moreButton.addEventListener("click", () => loadComments(true));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    submit.disabled = true;
    submit.textContent = "جارٍ إرسال التعليق…";
    status.textContent = "نجهّز التحقق من الطلب…";
    status.className = "rf-message";
    if (!status.isConnected) root.insertBefore(status, formWrap);
    try {
      const challenge = await requestJson(api + "/api/challenge?path=" + encodeURIComponent(articlePath));
      const proof = await solveChallenge(challenge.nonce, challenge.difficulty);
      status.textContent = "جارٍ إرسال تعليقك للمراجعة…";
      await requestJson(api + "/api/comments", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          articlePath,
          nickname: nameInput.value.trim(),
          body: bodyInput.value.trim(),
          website: trapInput.value,
          challengeId: challenge.id,
          counter: proof.counter,
          proof: proof.proof,
        }),
      });
      form.reset();
      status.textContent = "وصل تعليقك بنجاح. سيظهر للقراء بعد مراجعته.";
      await loadComments(false);
      status.textContent = "وصل تعليقك بنجاح. سيظهر للقراء بعد مراجعته.";
      status.className = "rf-message";
      if (!status.isConnected) root.insertBefore(status, toolbar);
    } catch (error) {
      status.textContent = error.message || "تعذر إرسال التعليق. حاول مجددًا.";
      status.className = "rf-message";
      if (!status.isConnected) root.insertBefore(status, formWrap);
    } finally {
      submit.disabled = false;
      submit.textContent = "إرسال التعليق";
    }
  });

  root.replaceChildren(toolbar, list, moreWrap, formWrap);
  moreWrap.hidden = true;
  loadComments(false);
}

function start() {
  document.querySelectorAll("[data-rf-comments]").forEach(init);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
