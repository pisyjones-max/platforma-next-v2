// Конфигурация AI-консультанта. Всё через переменные окружения — ключи в коде не хранятся.
//
//   AI_ENABLED=1                 — главный выключатель (по умолчанию ИИ выключен, работает обычный чат)
//   AI_P1_NAME / AI_P1_URL / AI_P1_KEY / AI_P1_MODEL   — первый провайдер (OpenAI-совместимый API)
//   AI_P2_*, AI_P3_*, AI_P4_*    — запасные провайдеры: при 429/5xx/таймауте берётся следующий
//   AI_DAILY_CAP=400             — общий потолок ответов ИИ в сутки (бережёт бесплатную квоту)
//   AI_MAX_TOKENS=700            — длина ответа
export interface ProviderConfig { name: string; baseUrl: string; apiKey: string; model: string }

export function aiEnabled(): boolean {
  return process.env.AI_ENABLED === '1'
}

export function getProviders(): ProviderConfig[] {
  const list: ProviderConfig[] = []
  for (let i = 1; i <= 4; i++) {
    const baseUrl = (process.env[`AI_P${i}_URL`] ?? '').replace(/\/+$/, '')
    const apiKey = process.env[`AI_P${i}_KEY`] ?? ''
    const model = process.env[`AI_P${i}_MODEL`] ?? ''
    if (baseUrl && apiKey && model) {
      list.push({ name: process.env[`AI_P${i}_NAME`] || `p${i}`, baseUrl, apiKey, model })
    }
  }
  return list
}

export const AI_DAILY_CAP = Number(process.env.AI_DAILY_CAP) || 400
export const AI_MAX_TOKENS = Number(process.env.AI_MAX_TOKENS) || 700
export const AI_TIMEOUT_MS = 25_000
