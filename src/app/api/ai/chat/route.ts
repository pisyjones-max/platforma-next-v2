import { NextRequest, NextResponse } from 'next/server'
import { isKvConfigured } from '@/lib/kv'
import { crmTouch, cleanVid } from '@/lib/crmStore'
import { bumpGoal } from '@/lib/metricsStore'
import { aiEnabled, getProviders } from '@/modules/ai/config'
import { checkLimits } from '@/modules/ai/rateLimit'
import { generateReply } from '@/modules/ai/orchestrator'
import { AiUnavailableError } from '@/modules/ai/provider'
import { currentProduct } from '@/modules/ai/context'
import {
  addMessage, createConversation, getConversation, getMessages, updateConversation, CID_RE,
} from '@/modules/ai/store'

export const maxDuration = 60

const safePage = (v: unknown) => {
  const s = String(v ?? '')
  return /^\/[A-Za-z0-9\-._~\/%]{0,300}$/.test(s) ? s : '/'
}

// POST { vid, conversationId?, message, page, pageTitle } → { ok, conversationId, reply? , fallback? }
// fallback:true — ИИ недоступен/выключен/лимит: виджет показывает обычную связь с менеджером.
export async function POST(req: NextRequest) {
  let body: any
  try { body = await req.json() } catch { return NextResponse.json({ ok: false }, { status: 400 }) }

  const vid = cleanVid(body.vid)
  const message = String(body.message ?? '').trim().slice(0, 2000)
  if (vid.length < 12 || !message) return NextResponse.json({ ok: false }, { status: 400 })

  if (!aiEnabled() || !getProviders().length || !isKvConfigured()) {
    return NextResponse.json({ ok: false, fallback: true, reason: 'disabled' })
  }

  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown'
  const lim = await checkLimits(vid, ip).catch(() => ({ ok: true as const }))
  if (!lim.ok) return NextResponse.json({ ok: false, fallback: true, reason: lim.reason }, { status: 429 })

  const page = safePage(body.page)
  const pageTitle = String(body.pageTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)

  try {
    // диалог: существующий (только свой) или новый
    let conv = CID_RE.test(String(body.conversationId ?? ''))
      ? await getConversation(String(body.conversationId), vid) : null
    const isNew = !conv
    if (!conv) conv = await createConversation(vid, page)

    await addMessage(conv.id, 'user', message)

    // менеджер уже в диалоге — ИИ не отвечает, сообщение увидит менеджер
    if (conv.handoff) {
      await updateConversation(conv, { lastPage: page, msgCount: conv.msgCount + 1 })
      return NextResponse.json({ ok: true, conversationId: conv.id, handoff: true })
    }

    const history = await getMessages(conv.id, 14)
    const cur = currentProduct(page)
    const products = cur && !conv.products.some(p => p.p === page)
      ? [...conv.products, { p: page, title: cur.title }].slice(-20) : conv.products

    let reply: string
    try {
      reply = (await generateReply(history, message, page)).text
    } catch (e) {
      if (!(e instanceof AiUnavailableError)) console.error('[AI] reply error:', e)
      await updateConversation(conv, { lastPage: page, products, msgCount: conv.msgCount + 1 })
      return NextResponse.json({ ok: false, fallback: true, reason: 'provider_down', conversationId: conv.id })
    }

    const saved = await addMessage(conv.id, 'assistant', reply)
    await updateConversation(conv, {
      title: isNew ? message.slice(0, 60) : conv.title,
      status: conv.status === 'new' ? 'consulting' : conv.status,
      lastPage: page, products, msgCount: conv.msgCount + 2,
    })

    // CRM + метрики: диалог попадает в карточку клиента, события — в статистику
    crmTouch({
      vid, event: { type: 'chat_in', text: `[ИИ] ${message}`, p: page, title: pageTitle || undefined },
      counters: { msgs: 1 }, lastMsg: message,
    }).catch(() => {})
    bumpGoal(isNew ? 'ai_dialog_start' : 'ai_message').catch(() => {})

    return NextResponse.json({ ok: true, conversationId: conv.id, reply: { id: saved.id, text: reply, ts: saved.ts } })
  } catch (e) {
    console.error('[AI] chat error:', e)
    return NextResponse.json({ ok: false, fallback: true, reason: 'error' }, { status: 500 })
  }
}
