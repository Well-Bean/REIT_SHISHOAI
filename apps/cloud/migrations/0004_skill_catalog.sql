-- 運営が配る Skills の目録（TBL-105、DM-22、D-54）。ファイルは R2 の skills/<id>.zip。
-- 中身は運営の PC で署名済みで、置き場は公開鍵で確かめてから載せる（秘密鍵は持たない）。
-- 相手（audience）と配るかどうか（status）は署名の外なので、管理画面で変えられる
CREATE TABLE skill_catalog (
  id TEXT PRIMARY KEY NOT NULL CHECK (length(id)=26),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 64),
  release TEXT NOT NULL CHECK (length(release) BETWEEN 1 AND 40),
  audience TEXT NOT NULL CHECK (audience IN ('all','sodateai','tsugimo')),
  display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 80),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1024),
  sha512 TEXT NOT NULL CHECK (length(sha512)=128),
  signature TEXT NOT NULL CHECK (length(signature) BETWEEN 1 AND 200),
  size INTEGER NOT NULL CHECK (size > 0),
  -- active＝配っている／stopped＝止めた／replaced＝新しい版に替わった
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stopped','replaced')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  -- 載せた・変えた運営者（メールかサービス用の通行証の ID）
  updated_by TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 320)
);
CREATE UNIQUE INDEX uq_skill_catalog_release ON skill_catalog (name, release);
CREATE INDEX idx_skill_catalog_status ON skill_catalog (status, audience);
