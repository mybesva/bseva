-- B News: short devotional stories written by admins. A table of its own with no link to users or bookings.
-- Read/unread lives on the reader's device, so reading news never writes here.
CREATE TABLE IF NOT EXISTS news_stories (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  -- The B-Seva card shown before every other story. Only a published story can hold it.
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  title_en TEXT NOT NULL DEFAULT '',
  body_en TEXT NOT NULL DEFAULT '',
  title_te TEXT NOT NULL DEFAULT '',
  body_te TEXT NOT NULL DEFAULT '',
  title_hi TEXT NOT NULL DEFAULT '',
  body_hi TEXT NOT NULL DEFAULT '',
  -- Key in the file storage (news/<uuid>.webp), never the picture itself.
  image_path TEXT,
  -- First time it was published; kept when a story is unpublished and published again.
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status = 'draft' OR published_at IS NOT NULL),
  CHECK (NOT is_pinned OR status = 'published')
);
CREATE INDEX IF NOT EXISTS idx_news_stories_feed ON news_stories (published_at DESC, id DESC) WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS uq_news_stories_pinned ON news_stories (is_pinned) WHERE is_pinned;
ALTER TABLE news_stories ENABLE ROW LEVEL SECURITY;
