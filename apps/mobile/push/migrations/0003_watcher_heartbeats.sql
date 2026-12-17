CREATE TABLE IF NOT EXISTS watcher_heartbeats (
  environment_id TEXT PRIMARY KEY NOT NULL,
  last_seen_at INTEGER NOT NULL,
  offline_notified_at INTEGER,
  paused INTEGER NOT NULL DEFAULT 0,
  devices_json TEXT NOT NULL DEFAULT '[]'
);
