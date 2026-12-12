export interface MonthlyBook { title:string; author:string; description:string; whySelected:string; readingPeriod:string; cover?:string; articlePath?:string; discussionUrl?:string; }
export interface ReadingChallenge { title:string; description:string; startDate:string; endDate:string; goals:string[]; participationSteps:string[]; discussionUrl?:string; }
export interface ArchivedReadingProgram { id:string; period:string; bookTitle?:string; challengeTitle?:string; note?:string; bookPath?:string; challengePath?:string; }

// حدّث هذه البيانات عند اعتماد كتاب الشهر والتحدّي الجديدين.
export const currentBook:MonthlyBook|null=null;
export const currentChallenge:ReadingChallenge|null=null;
// أضف كل دورة هنا بعد انتهائها لتظهر في صفحة الأرشيف.
export const readingArchive:ArchivedReadingProgram[]=[];
