-- 担当者が本人と相談して勤務を依頼できた場合に公開できるよう、勤務不可による公開制限を外す。
-- 公開済み配置日の本人による申告変更を拒否するトリガーは残す。
DROP TRIGGER `shifts_check_availability_before_publish`;
