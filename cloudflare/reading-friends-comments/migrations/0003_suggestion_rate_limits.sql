-- Hashed source identifiers only; retain fixed-window counters for at most 24 hours.
CREATE TABLE IF NOT EXISTS suggestion_rate_limits (
 ip_hash TEXT NOT NULL,
 window_start INTEGER NOT NULL,
 request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY (ip_hash, window_start)
);
CREATE INDEX IF NOT EXISTS idx_suggestion_rate_limits_cleanup ON suggestion_rate_limits(window_start);
