import { complete, type ChatMsg } from './provider'
import { SYSTEM_PROMPT } from './prompt'
import { buildContext } from './context'
import type { StoredMsg } from './store'

const HISTORY_LIMIT = 12   // сколько последних сообщений уходит в модель

export async function generateReply(history: StoredMsg[], userText: string, page: string) {
  const prevText = history.filter(m => m.role === 'user').slice(0, -1).slice(-3).map(m => m.text).find(t => t.length > 12) ?? ''
  const ctx = buildContext(page, userText, prevText)
  const msgs: ChatMsg[] = [
    { role: 'system', content: `${SYSTEM_PROMPT}\n\n=== КОНТЕКСТ ===\n${ctx}` },
    ...history.slice(-HISTORY_LIMIT).map((m): ChatMsg => ({
      role: m.role === 'user' ? 'user' : 'assistant',   // реплики менеджера для модели — тоже «ассистент»
      content: m.text,
    })),
  ]
  return complete(msgs)
}
