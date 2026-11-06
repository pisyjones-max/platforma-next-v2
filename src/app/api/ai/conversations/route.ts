import { NextRequest, NextResponse } from 'next/server'
import { isKvConfigured } from '@/lib/kv'
import { cleanVid } from '@/lib/crmStore'
import { getConversation, getMessages, listConversations, CID_RE } from '@/modules/ai/store'

// GET ?vid=…            → последние 5 диалогов посетителя
// GET ?vid=…&id=…       → сообщения одного диалога (только своего)
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const vid = cleanVid(url.searchParams.get('vid'))
  if (vid.length < 12) return NextResponse.json({ ok: false }, { status: 400 })
  if (!isKvConfigured()) return NextResponse.json({ ok: true, conversations: [] })

  try {
    const id = url.searchParams.get('id') ?? ''
    if (id) {
      if (!CID_RE.test(id)) return NextResponse.json({ ok: false }, { status: 400 })
      const conv = await getConversation(id, vid)
      if (!conv) return NextResponse.json({ ok: false }, { status: 404 })
      return NextResponse.json({ ok: true, conversation: { id: conv.id, title: conv.title, handoff: conv.handoff }, messages: await getMessages(id) },
        { headers: { 'Cache-Control': 'no-store' } })
    }
    const list = await listConversations(vid, 5)
    return NextResponse.json({
      ok: true,
      conversations: list.map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, createdAt: c.createdAt, handoff: c.handoff, msgCount: c.msgCount })),
    }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('[AI] conversations error:', e)
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
