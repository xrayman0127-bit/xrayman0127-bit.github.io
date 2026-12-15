import { getCollection } from "astro:content";

export const prerender = true;

export async function GET() {
  const posts = (await getCollection("posts", ({ data }) => !data.draft))
    .sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());

  const articles = posts.map((post) => ({
    id: post.id,
    title: post.data.title,
    description: post.data.description,
    publishedAt: post.data.pubDate.toISOString(),
    section: post.data.section,
    author: post.data.author ?? null,
    book: post.data.book ?? null,
    bookAuthor: post.data.bookAuthor ?? null,
    tags: post.data.tags,
    body: post.body,
    url: new URL(`posts/${post.id}/`, import.meta.env.SITE).toString(),
  }));

  return new Response(JSON.stringify({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    articles,
  }), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}
