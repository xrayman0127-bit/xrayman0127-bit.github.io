const STORAGE_KEY = "reading-friends-reading-list-v1";

function readSavedIds(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(value)
      ? [...new Set(value.filter((item): item is string => typeof item === "string"))]
      : [];
  } catch {
    return [];
  }
}

function syncReadingList(): void {
  const savedIds = new Set(readSavedIds());

  document.querySelectorAll<HTMLButtonElement>("[data-reading-list-toggle]").forEach((button) => {
    const postId = button.dataset.postId;
    if (!postId) return;
    const isSaved = savedIds.has(postId);
    const label = button.querySelector<HTMLElement>("[data-reading-list-label]");
    if (label) label.textContent = isSaved ? "إزالة من قائمتي" : "أضف إلى قائمة قراءتي";
    button.setAttribute("aria-pressed", String(isSaved));
    button.setAttribute(
      "aria-label",
      isSaved
        ? `إزالة ${button.dataset.postTitle ?? "المقال"} من قائمة قراءتي`
        : `إضافة ${button.dataset.postTitle ?? "المقال"} إلى قائمة قراءتي`,
    );
    button.classList.toggle("is-saved", isSaved);
  });

  const listItems = document.querySelectorAll<HTMLElement>("[data-reading-list-item]");
  let visibleCount = 0;
  listItems.forEach((item) => {
    const isSaved = savedIds.has(item.dataset.readingListItem ?? "");
    item.hidden = !isSaved;
    if (isSaved) visibleCount += 1;
  });

  const emptyState = document.querySelector<HTMLElement>("[data-reading-list-empty]");
  if (emptyState) emptyState.hidden = visibleCount > 0;

  const count = document.querySelector<HTMLElement>("[data-reading-list-count]");
  if (count) {
    count.textContent = visibleCount === 0
      ? "لا توجد مقالات محفوظة في قائمتك حالياً."
      : visibleCount === 1
        ? "لديك مقال واحد في قائمة قراءتك."
        : visibleCount === 2
          ? "لديك مقالان في قائمة قراءتك."
          : `لديك ${visibleCount} مقالات في قائمة قراءتك.`;
  }
}

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest<HTMLButtonElement>("[data-reading-list-toggle]");
  if (!button) return;

  const postId = button.dataset.postId;
  if (!postId) return;

  const savedIds = readSavedIds();
  const nextIds = savedIds.includes(postId)
    ? savedIds.filter((id) => id !== postId)
    : [...savedIds, postId];

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextIds));
    syncReadingList();
  } catch {
    const label = button.querySelector<HTMLElement>("[data-reading-list-label]");
    if (label) label.textContent = "تعذّر حفظ القائمة";
  }
});

window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_KEY) syncReadingList();
});

syncReadingList();
