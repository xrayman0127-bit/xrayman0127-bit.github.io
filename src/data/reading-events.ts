export interface ReadingEvent {
  id: string;
  title: string;
  date: string;
  dateLabel: string;
  timeLabel: string;
  bookTitle: string;
  discussionScope: string;
  venue: string;
  location: string;
  description: string;
  status: "upcoming" | "past";
  discussionUrl?: string;
}

// أضف الفعاليات القادمة هنا، وانقل الفعالية إلى الأرشيف بعد انتهائها.
export const readingEvents: ReadingEvent[] = [
  {
    id: "maraqi-al-waei-first-ten-chapters",
    title: "نقاش كتاب مراقي الوعي",
    date: "2026-12-18",
    dateLabel: "الجمعة 18 ديسمبر 2026",
    timeLabel: "الساعة 8:00 صباحاً",
    bookTitle: "مراقي الوعي",
    discussionScope: "مناقشة أول عشرة فصول من الكتاب",
    venue: "معهد الرؤية",
    location: "محلية فوربرنقا",
    description: "لقاء قرائي لنتشارك الأفكار والانطباعات والأسئلة التي تثيرها الفصول العشرة الأولى من كتاب مراقي الوعي.",
    status: "upcoming",
    discussionUrl: "https://chat.whatsapp.com/HAhE5mrTyzE40LdYi8Ag6o?s=cl&p=a&iam=2",
  },
];
