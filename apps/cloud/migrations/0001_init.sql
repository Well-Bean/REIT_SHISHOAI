-- SHISHOAI サービス（運営の D1）。会話・ファイル・業務データ・個人を特定できる値は持たない（DBP-1・12・16）
-- 計測（TBL-103）：同意した端末だけの匿名イベント。IP は持たない
CREATE TABLE telemetry_events (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
  anon_device_id TEXT NOT NULL CHECK (length(anon_device_id)=26),
  event_date TEXT NOT NULL CHECK (event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  feature TEXT NOT NULL CHECK (length(feature) BETWEEN 1 AND 40),
  success INTEGER NOT NULL DEFAULT 1 CHECK (success IN (0,1)),
  count INTEGER NOT NULL DEFAULT 1 CHECK (count >= 1),
  app_version TEXT NOT NULL CHECK (length(app_version) BETWEEN 1 AND 20),
  os TEXT NOT NULL CHECK (os IN ('mac','windows')),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_telemetry_date ON telemetry_events (event_date, feature);
CREATE INDEX idx_telemetry_device ON telemetry_events (anon_device_id);

-- 配布の集計（TBL-104）：日（JST）×OS×版×系統×国
CREATE TABLE download_daily (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  os TEXT NOT NULL CHECK (os IN ('mac','windows')),
  app_version TEXT NOT NULL CHECK (length(app_version) BETWEEN 1 AND 20),
  channel TEXT NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable','beta')),
  country TEXT NOT NULL DEFAULT 'XX' CHECK (length(country)=2),
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX uq_download_daily_key ON download_daily (day, os, app_version, channel, country);
