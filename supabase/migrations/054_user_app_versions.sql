-- Which app version each signed-in user has: one row per user, app and platform, updated when they open the app.
-- Apps released before this never report, so they are counted as "not known".
CREATE TABLE IF NOT EXISTS user_app_versions (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app TEXT NOT NULL,
  platform TEXT NOT NULL CHECK (platform IN ('ios', 'android')),
  version TEXT NOT NULL,
  build TEXT,
  os_version TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, app, platform)
);
CREATE INDEX IF NOT EXISTS idx_user_app_versions_app ON user_app_versions (app, platform, last_seen_at DESC);
ALTER TABLE user_app_versions ENABLE ROW LEVEL SECURITY;
