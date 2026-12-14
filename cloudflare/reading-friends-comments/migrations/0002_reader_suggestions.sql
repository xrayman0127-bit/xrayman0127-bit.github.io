-- Private reader suggestions; never exposed through a public listing endpoint.
CREATE TABLE IF NOT EXISTS reader_suggestions (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL,
 category TEXT NOT NULL CHECK (category IN ('books','events','community','website','other')),
 details TEXT NOT NULL,
 nickname TEXT,
 status TEXT NOT NULL CHECK (status IN ('pending','considering','implemented','rejected')),
 created_at INTEGER NOT NULL,
 moderated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_reader_suggestions_moderation ON reader_suggestions(status, created_at ASC);
