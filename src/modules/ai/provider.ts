// Адаптер к любому OpenAI-совместимому API (Gemini, Groq, OpenRouter, Cerebras, Mistral, OpenCode Zen и др.).
// Смена модели или провайдера = смена переменных окружения, код не трогаем.
import { getProviders, AI_MAX_TOKENS, AI_TIMEOUT_MS } from './config'

export interface ChatMsg { role: 'system' | 'user' | 'assistant'; content: string }
export interface CompletionResult { text: string; provider: string; model: string }

export class AiUnavailableError extends Error {}

export async function complete(messages: ChatMsg[]): Promise<CompletionResult> {
  const providers = getProviders()
  if (!providers.length) throw new AiUnavailableError('no providers configured')

  const errors: string[] = []
  for (const p of providers) {
    try {
      const res = await fetch(`${p.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.apiKey}` },
        signal: AbortSignal.timeout(AI_TIMEOUT_MS),
        body: JSON.stringify({ model: p.model, messages, temperature: 0.3, max_tokens: AI_MAX_TOKENS, ...(p.baseUrl.includes('polza.ai') ? { reasoning: { enabled: false } } : {}) }),
      })
      if (!res.ok) {
        errors.push(`${p.name}: HTTP ${res.status}`)
        continue // 429 / 5xx / 4xx — пробуем следующего провайдера
      }
      const data = await res.json()
      const text = String(data?.choices?.[0]?.message?.content ?? '').trim()
      if (!text) { errors.push(`${p.name}: empty`); continue }
      return { text, provider: p.name, model: p.model }
    } catch (e) {
      errors.push(`${p.name}: ${e instanceof Error ? e.message : 'error'}`)
    }
  }
  console.error('[AI] all providers failed:', errors.join(' | '))
  throw new AiUnavailableError(errors.join(' | '))
}
