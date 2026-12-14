-- Reader Library v1 — private D1 database, separate from comments and suggestions.
-- Public queries must always filter status = 'approved'.

CREATE TABLE IF NOT EXISTS reader_submissions (
  id TEXT PRIMARY KEY,
  slug TEXT UNIQUE,
  book_title TEXT NOT NULL CHECK (length(trim(book_title)) BETWEEN 1 AND 160),
  book_author TEXT NOT NULL CHECK (length(trim(book_author)) BETWEEN 1 AND 120),
  submission_type TEXT NOT NULL CHECK (submission_type IN ('review', 'summary', 'impression')),
  rating INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  recommendation TEXT CHECK (recommendation IS NULL OR recommendation IN ('yes', 'no', 'unsure')),
  spoiler INTEGER NOT NULL DEFAULT 0 CHECK (spoiler IN (0, 1)),
  content TEXT NOT NULL CHECK (length(trim(content)) BETWEEN 80 AND 12000),
  nickname TEXT CHECK (nickname IS NULL OR length(nickname) <= 40),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at INTEGER NOT NULL,
  moderated_at INTEGER,
  published_at INTEGER,
  CHECK (submission_type = 'review' OR rating IS NULL OR rating BETWEEN 1 AND 5)
);

CREATE INDEX IF NOT EXISTS idx_reader_submissions_moderation
  ON reader_submissions (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_reader_submissions_public
  ON reader_submissions (status, published_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_reader_submissions_book
  ON reader_submissions (book_title, book_author, status);

-- Store only a one-way hash of the source address for hourly abuse prevention.
-- Raw IP addresses are never persisted.
CREATE TABLE IF NOT EXISTS reader_submission_rate_limits (
  ip_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, window_start)
);

CREATE INDEX IF NOT EXISTS idx_reader_submission_rate_limits_cleanup
  ON reader_submission_rate_limits (window_start);
