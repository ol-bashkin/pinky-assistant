-- Миграция 002: Состояние беседы для сворачивания (этап 3)
-- Добавляет колонки для отслеживания сворачивания бесед и их выжимок.
-- Все существующие строки остаются валидными: новые колонки nullable
-- (кроме summary_attempts с DEFAULT 0).
--
-- Состояния беседы (по комбинации полей):
-- - Активна: ended_at IS NULL, wrapped_at IS NULL
-- - Закрыта, не свёрнута: ended_at IS NOT NULL, wrapped_at IS NULL
-- - Pending выжимка: wrapped_at IS NOT NULL, summary_status = 'pending'
-- - Выжимка готова: wrapped_at IS NOT NULL, summary_status = 'done'
-- - Слишком короткая: wrapped_at IS NOT NULL, summary_status = 'skipped'
-- - Выжимка упала: wrapped_at IS NOT NULL, summary_status = 'failed'

ALTER TABLE conversations ADD COLUMN last_message_at TIMESTAMP;
ALTER TABLE conversations ADD COLUMN wrapped_at TIMESTAMP;
ALTER TABLE conversations ADD COLUMN summary_path TEXT;
ALTER TABLE conversations ADD COLUMN log_path TEXT;
ALTER TABLE conversations ADD COLUMN summary_status TEXT;
ALTER TABLE conversations ADD COLUMN summary_attempts INTEGER NOT NULL DEFAULT 0;
