-- Рантайм-оверрайды операционных настроек (поверх дефолтов config.yaml).
-- Пишет только бот (SettingsStore), на whitelist ключей. config.yaml не трогается.
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
