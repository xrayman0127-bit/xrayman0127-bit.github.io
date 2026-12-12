export type CommunityRole = "reader" | "reviewer" | "summarizer" | "volunteer";

export interface CommunityMember {
  displayName: string;
  role: CommunityRole;
  bio?: string;
  contributions?: string[];
  /** Set only after the person explicitly approves this public profile and its exact fields. */
  publicConsent: true;
}

/**
 * لا تضف أي ملف شخصي قبل الحصول على موافقة صريحة مستقلة على النشر العام.
 * اسم الظهور في مقال أو نموذج مساهمة لا يُعد موافقة على هذه الصفحة.
 * أضف فقط الاسم والوصف والمساهمات التي وافق الشخص تحديداً على عرضها.
 */
export const communityMembers: CommunityMember[] = [];
