import { getCollection } from "astro:content";
import type { APIRoute } from "astro";

const site = "https://xrayman0127-bit.github.io";

export const GET: APIRoute = async () => {
  const posts = await getCollection("posts", ({ data }) => !data.draft);
  const staticPaths = [
    "/",
    "/sections/reviews/",
    "/sections/summaries/",
    "/sections/recommendations/",
    "/contact/",
    "/contributions/",
    "/copyright/",
    "/disclaimer/",
    "/privacy/",
    "/terms/",
  ];

  const urls = [
    ...staticPaths.map((path) => ({ loc: new URL(path, site).href })),
    ...posts.map((post) => ({
      loc: new URL(`/posts/${post.id}/`, site).href,
      lastmod: post.data.pubDate.toISOString(),
    })),
  ];

  const entries = urls
    .map(({ loc, lastmod }) => {
      const lastmodTag = lastmod ? `<lastmod>${lastmod}</lastmod>` : "";
      return `<url><loc>${loc}</loc>${lastmodTag}</url>`;
    })
    .join("");

  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`,
    {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, max-age=0, s-maxage=3600",
      },
    },
  );
};
