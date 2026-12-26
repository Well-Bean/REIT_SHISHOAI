-- 道具の組の印（D-55）：サービスの Skills の ID。道具の組を持つサービス向けの行だけに入れる
ALTER TABLE skill_catalog ADD COLUMN tool_set_package TEXT CHECK (tool_set_package IS NULL OR audience IN ('sodateai', 'tsugimo'));
