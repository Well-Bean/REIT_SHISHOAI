-- 問い合わせの、送り元ごとの1日の通数（日本時間の日ごと）。1つの送り元が全体の上限を使い切らないように数えるだけ（SEC-005）。
-- 送り元は、秘密の鍵と日付で作った短い印（HMAC の先頭16桁）だけを持つ。日をまたぐと別の印になり、IP には戻せない。
-- 中身・宛先は持たない。次の日の定期の片づけで消す（DBP-1・12・16）
CREATE TABLE inquiry_ip_daily (
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  sender TEXT NOT NULL CHECK (length(sender) = 16),
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (day, sender)
);
