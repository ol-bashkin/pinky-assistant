import { pino } from "pino";

// Структурные JSON-логи; docker logs — единственное место наблюдения (docs/dev.md)
export const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
