import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";

const posts = defineCollection({
  loader: glob({ pattern: "**/*.md", base: "./src/content/posts" }),
  schema: z.object({
    title: z.string().trim().min(8, "عنوان المقال قصير جداً").max(120, "عنوان المقال طويل جداً"),
    description: z.string().trim().min(40, "وصف المقال يحتاج إلى مزيد من التوضيح").max(220, "وصف المقال طويل جداً"),
    pubDate: z.coerce.date(),
    section: z.enum(["reviews", "summaries", "recommendations"]),
    author: z.string().trim().min(1).max(80).optional(),
    book: z.string().trim().min(1).max(120).optional(),
    bookAuthor: z.string().trim().min(1).max(100).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(12, "لا يمكن إضافة أكثر من 12 وسماً").default([])
      .refine((tags) => new Set(tags).size === tags.length, "يجب ألا تتكرر الوسوم"),
    draft: z.boolean().default(false),
  }),
});

export const collections = { posts };
