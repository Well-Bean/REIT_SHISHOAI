-- 問い合わせの1日の通数（日本時間の日ごと）。呼び過ぎでメールの送信枠を使い切らないために数えるだけで、
-- 中身・宛先・送り元は持たない（DBP-1・12・16）
CREATE TABLE inquiry_daily (
  day TEXT PRIMARY KEY NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0)
);
