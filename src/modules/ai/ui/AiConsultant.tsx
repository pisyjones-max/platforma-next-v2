'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useUI } from '@/context/UIContext'
import { renderMarkdown } from './markdown'

interface Msg { id: number | string; role: 'user' | 'assistant' | 'manager'; text: string; ts: number; error?: boolean }
interface ConvItem { id: string; title: string; updatedAt: number; handoff: boolean }

const CID_KEY = 'plt_ai_cid'

function rnd() { return Math.random().toString(36).slice(2, 10).padEnd(8, '0') }

// Тот же постоянный ID посетителя, что использует живой чат и CRM (plt_vid)
function getVid(): string {
  try {
    let v = localStorage.getItem('plt_vid')
    if (!v || v.length < 12) {
      v = rnd() + rnd() + rnd()
      localStorage.setItem('plt_vid', v)
      document.cookie = `plt_vid=${v}; max-age=31536000; path=/; SameSite=Lax`
    }
    return v
  } catch { return rnd() + rnd() + rnd() }
}

const fmtTime = (ts: number) =>
  new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
const fmtDay = (ts: number) =>
  new Date(ts).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })

const SUGGEST_PRODUCT = ['Для чего подходит этот товар?', 'Сколько понадобится на мою кровлю?', 'Чем можно заменить подешевле?']
const SUGGEST_GENERAL = ['Помогите выбрать кровлю для дачи', 'Сравните металлочерепицу и профнастил', 'Что нужно для утепления фасада?']

export function AiConsultant() {
  const ctx = useUI()
  const pathname = usePathname()
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [cid, setCid] = useState<string | null>(null)
  const [list, setList] = useState<ConvItem[]>([])
  const [showHistory, setShowHistory] = useState(false)
  const [handoff, setHandoff] = useState(false)
  const [ready, setReady] = useState(false)
  const [leadOpen, setLeadOpen] = useState(false)
  const [lead, setLead] = useState({ name: '', phone: '', agree: false })
  const [leadState, setLeadState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  const bottomRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)
  const vidRef = useRef('')
  const cidRef = useRef<string | null>(null)
  cidRef.current = cid

  const onProduct = /^\/catalog\/[^/]+\/[^/]+/.test(pathname || '')

  const refreshList = useCallback(async () => {
    try {
      const r = await fetch(`/api/ai/conversations?vid=${vidRef.current}`, { cache: 'no-store' })
      const d = await r.json()
      if (d?.ok) setList(d.conversations)
      return (d?.ok ? d.conversations : []) as ConvItem[]
    } catch { return [] as ConvItem[] }
  }, [])

  const loadConv = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/ai/conversations?vid=${vidRef.current}&id=${id}`, { cache: 'no-store' })
      const d = await r.json()
      if (!d?.ok) return false
      setMsgs(d.messages as Msg[])
      setCid(id); setHandoff(!!d.conversation?.handoff)
      try { localStorage.setItem(CID_KEY, id) } catch {}
      return true
    } catch { return false }
  }, [])

  // Первое открытие: восстанавливаем последний активный диалог с сервера
  useEffect(() => {
    if (!ctx.aiOpen || ready) return
    vidRef.current = getVid()
    ;(async () => {
      const items = await refreshList()
      let saved: string | null = null
      try { saved = localStorage.getItem(CID_KEY) } catch {}
      const target = (saved && items.find(i => i.id === saved)?.id) || items[0]?.id
      if (target) await loadConv(target)
      setReady(true)
    })()
  }, [ctx.aiOpen, ready, refreshList, loadConv])

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }) }, [msgs, busy, ctx.aiOpen])

  // На телефоне открытый чат не даёт странице прокручиваться под ним
  useEffect(() => {
    if (!ctx.aiOpen || window.innerWidth > 640) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prev }
  }, [ctx.aiOpen])

  useEffect(() => {
    if (!ctx.aiOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') ctx.closeAi() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ctx.aiOpen, ctx])

  const send = useCallback(async (raw: string) => {
    const text = raw.trim()
    if (!text || busy) return
    if (!vidRef.current) vidRef.current = getVid()
    setInput(''); setShowHistory(false)
    if (taRef.current) taRef.current.style.height = 'auto'
    const now = Date.now()
    setMsgs(m => [...m, { id: `u${now}`, role: 'user', text, ts: now }])
    setBusy(true)
    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vid: vidRef.current, conversationId: cidRef.current, message: text,
          page: pathname || '/', pageTitle: document.title || '',
        }),
      })
      const d = await res.json().catch(() => ({}))
      if (d?.conversationId && d.conversationId !== cidRef.current) {
        setCid(d.conversationId)
        try { localStorage.setItem(CID_KEY, d.conversationId) } catch {}
      }
      if (d?.ok && d.reply) {
        setMsgs(m => [...m, { id: d.reply.id, role: 'assistant', text: d.reply.text, ts: d.reply.ts }])
      } else if (d?.ok && d.handoff) {
        setHandoff(true)
      } else {
        const why = d?.reason === 'visitor' || d?.reason === 'ip' ? 'Слишком много сообщений подряд — подождите пару минут.'
          : 'Консультант временно недоступен. Напишите менеджеру — ответим в течение нескольких минут.'
        setMsgs(m => [...m, { id: `e${Date.now()}`, role: 'assistant', text: why, ts: Date.now(), error: true }])
      }
    } catch {
      setMsgs(m => [...m, { id: `e${Date.now()}`, role: 'assistant', text: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.', ts: Date.now(), error: true }])
    } finally {
      setBusy(false)
      refreshList()
    }
  }, [busy, pathname, refreshList])

  // Быстрый вопрос с карточки товара (кнопки «Есть вопрос по товару?»)
  const lastNonce = useRef(0)
  useEffect(() => {
    if (!ctx.aiOpen || !ctx.aiNonce || ctx.aiNonce === lastNonce.current) return
    lastNonce.current = ctx.aiNonce
    if (!ctx.aiPrefill) return
    if (ctx.aiAutoSend) {
      const t = setTimeout(() => { if (!busy) send(ctx.aiPrefill) }, ready ? 0 : 600)
      return () => clearTimeout(t)
    }
    setInput(ctx.aiPrefill)
    setTimeout(() => taRef.current?.focus(), 50)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.aiNonce, ctx.aiOpen, ready])

  const newConv = () => {
    setCid(null); setMsgs([]); setHandoff(false); setShowHistory(false)
    try { localStorage.removeItem(CID_KEY) } catch {}
    setTimeout(() => taRef.current?.focus(), 50)
  }

  const callManager = () => { ctx.closeAi(); ctx.openChat() }

  const sendLead = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!lead.agree || leadState === 'busy') return
    setLeadState('busy')
    try {
      const r = await fetch('/api/order/callback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: lead.phone, product: `Чат-консультант. Имя: ${lead.name.trim()}. Страница: ${pathname}` }),
      })
      const d = await r.json()
      setLeadState(d?.ok || d?.saved || d?.duplicate ? 'done' : 'error')
    } catch { setLeadState('error') }
  }

  if (!ctx.aiOpen) return null
  const suggestions = onProduct ? SUGGEST_PRODUCT : SUGGEST_GENERAL

  return (
    <>
      <style>{CSS}</style>
      <div className="ai-backdrop" onClick={ctx.closeAi} />
      <aside className="ai-panel" role="dialog" aria-label="Консультант PLATFORMA">
        <header className="ai-head">
          <div className="ai-logo">✦</div>
          <div className="ai-title">
            <b>Консультант PLATFORMA</b>
            <span>Поможем подобрать материалы</span>
          </div>
          <button className="ai-icon" onClick={() => setShowHistory(s => !s)} aria-label="История диалогов" title="История диалогов">🕘</button>
          <button className="ai-icon" onClick={newConv} aria-label="Новый диалог" title="Новый диалог">＋</button>
          <button className="ai-icon" onClick={ctx.closeAi} aria-label="Закрыть" title="Закрыть">✕</button>
        </header>

        {showHistory && (
          <div className="ai-history">
            <div className="ai-history-title">Последние диалоги</div>
            {list.length === 0 && <div className="ai-history-empty">Пока нет сохранённых диалогов</div>}
            {list.map(c => (
              <button key={c.id} className={`ai-history-item${c.id === cid ? ' active' : ''}`}
                onClick={() => { loadConv(c.id); setShowHistory(false) }}>
                <span>{c.title || 'Диалог'}</span>
                <small>{fmtDay(c.updatedAt)} {fmtTime(c.updatedAt)}</small>
              </button>
            ))}
          </div>
        )}

        <div className="ai-scroll">
          {msgs.length === 0 && (
            <div className="ai-welcome">
              <div className="ai-welcome-logo">✦</div>
              <h2>Чем помочь?</h2>
              <p>Подберу материалы, сравню товары, подскажу по размерам и применению. Цены беру из каталога.</p>
              <div className="ai-chips">
                {suggestions.map(s => <button key={s} className="ai-chip" onClick={() => send(s)}>{s}</button>)}
              </div>
            </div>
          )}

          {msgs.map(m => (
            <div key={m.id} className={`ai-row ${m.role === 'user' ? 'user' : 'bot'}`}>
              {m.role !== 'user' && <div className="ai-avatar">{m.role === 'manager' ? '👷' : '✦'}</div>}
              <div className="ai-bubble-wrap">
                {m.role === 'user'
                  ? <div className="ai-bubble user">{m.text}</div>
                  : <div className={`ai-bubble bot${m.error ? ' err' : ''}`} dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />}
                {m.error && <button className="ai-link" onClick={callManager}>Написать менеджеру</button>}
                <time>{m.role === 'manager' ? 'Менеджер · ' : ''}{fmtTime(m.ts)}</time>
              </div>
            </div>
          ))}

          {busy && (
            <div className="ai-row bot">
              <div className="ai-avatar">✦</div>
              <div className="ai-bubble bot"><span className="ai-dots"><i /><i /><i /></span></div>
            </div>
          )}

          {handoff && <div className="ai-note">Менеджер подключён к диалогу и ответит вам здесь.</div>}
          <div ref={bottomRef} />
        </div>

        <footer className="ai-foot">
          {leadOpen && (leadState === 'done'
            ? <div className="ai-note">Спасибо! Менеджер перезвонит вам.</div>
            : <form className="ai-lead" onSubmit={sendLead}>
                <input required maxLength={60} placeholder="Ваше имя" autoComplete="name" value={lead.name} onChange={e => setLead({ ...lead, name: e.target.value })} />
                <input required type="tel" maxLength={30} placeholder="Телефон" autoComplete="tel" value={lead.phone} onChange={e => setLead({ ...lead, phone: e.target.value })} />
                <label><input type="checkbox" required checked={lead.agree} onChange={e => setLead({ ...lead, agree: e.target.checked })} /> <span>Согласен на обработку персональных данных по <a href="/privacy" target="_blank">политике</a></span></label>
                {leadState === 'error' && <div className="ai-bubble err">Не получилось отправить. Проверьте номер.</div>}
                <button type="submit" disabled={leadState === 'busy'}>Жду звонка</button>
              </form>)}
          <div className="ai-inputbox">
            <textarea
              ref={taRef} rows={1} value={input} maxLength={2000}
              placeholder="Напишите вопрос…" aria-label="Сообщение"
              onChange={e => {
                setInput(e.target.value)
                e.target.style.height = 'auto'
                e.target.style.height = Math.min(e.target.scrollHeight, 140) + 'px'
              }}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(input) } }}
            />
            <button className="ai-send" onClick={() => send(input)} disabled={busy || !input.trim()} aria-label="Отправить">➤</button>
          </div>
          <div className="ai-disclaimer">
            Отвечает виртуальный помощник. <button className="ai-link" onClick={() => setLeadOpen(o => !o)}>Заказать звонок</button> · <button className="ai-link" onClick={callManager}>Чат с менеджером</button>
          </div>
        </footer>
      </aside>
    </>
  )
}

const CSS = `
.ai-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.25);z-index:699;animation:aiFade .2s}
.ai-panel{position:fixed;top:0;right:0;bottom:0;width:min(440px,100vw);z-index:700;background:#fff;display:flex;flex-direction:column;box-shadow:-12px 0 48px rgba(0,0,0,.2);animation:aiSlide .28s cubic-bezier(.22,1,.36,1);color:#1A1916;font-size:15px;line-height:1.5}
.ai-head{display:flex;align-items:center;gap:8px;padding:max(12px,env(safe-area-inset-top)) 12px 12px 14px;border-bottom:1px solid #eee;background:#fff}
.ai-logo{width:36px;height:36px;border-radius:50%;background:#C8102E;color:#fff;display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0}
.ai-title{flex:1;min-width:0;display:flex;flex-direction:column}
.ai-title b{font-size:15px}
.ai-title span{font-size:12px;color:#777;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ai-icon{width:36px;height:36px;border:none;background:transparent;border-radius:8px;cursor:pointer;font-size:16px;color:#444}
.ai-icon:hover{background:#f2f2f2}
.ai-history{border-bottom:1px solid #eee;padding:8px 10px;background:#fafafa;max-height:45%;overflow:auto}
.ai-history-title{font-size:12px;color:#777;padding:4px 6px}
.ai-history-empty{font-size:13px;color:#999;padding:6px}
.ai-history-item{display:flex;justify-content:space-between;gap:10px;width:100%;text-align:left;border:none;background:transparent;padding:9px 8px;border-radius:8px;cursor:pointer;font-size:14px}
.ai-history-item span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ai-history-item small{color:#888;flex-shrink:0}
.ai-history-item:hover,.ai-history-item.active{background:#eee}
.ai-scroll{flex:1;overflow-y:auto;padding:16px 14px;display:flex;flex-direction:column;gap:14px;overscroll-behavior:contain}
.ai-welcome{margin:auto;text-align:center;padding:10px 6px}
.ai-welcome-logo{width:52px;height:52px;border-radius:50%;background:#C8102E;color:#fff;font-size:26px;display:flex;align-items:center;justify-content:center;margin:0 auto 12px}
.ai-welcome h2{margin:0 0 6px;font-size:22px}
.ai-welcome p{margin:0 0 16px;color:#666;font-size:14px}
.ai-chips{display:flex;flex-direction:column;gap:8px}
.ai-chip{border:1px solid #e3e3e3;background:#fff;border-radius:12px;padding:10px 14px;text-align:left;cursor:pointer;font-size:14px}
.ai-chip:hover{background:#f6f6f6}
.ai-row{display:flex;gap:8px;align-items:flex-start}
.ai-row.user{justify-content:flex-end}
.ai-avatar{width:28px;height:28px;border-radius:50%;background:#C8102E;color:#fff;display:flex;align-items:center;justify-content:center;font-size:13px;flex-shrink:0;margin-top:2px}
.ai-bubble-wrap{display:flex;flex-direction:column;max-width:86%;min-width:0}
.ai-row.user .ai-bubble-wrap{align-items:flex-end}
.ai-bubble{word-wrap:break-word;overflow-wrap:anywhere}
.ai-bubble.user{background:#f1f1f1;border-radius:18px;padding:9px 14px;white-space:pre-wrap}
.ai-bubble.bot{padding:2px 0}
.ai-bubble.err{color:#a40d24}
.ai-bubble.bot p{margin:0 0 8px}.ai-bubble.bot p:last-child{margin-bottom:0}
.ai-bubble.bot ul,.ai-bubble.bot ol{margin:0 0 8px;padding-left:20px}
.ai-bubble.bot li{margin:2px 0}
.ai-bubble.bot a{color:#C8102E;text-decoration:underline}
.ai-bubble.bot h1,.ai-bubble.bot h2,.ai-bubble.bot h3{font-size:15px;margin:8px 0 4px}
.ai-bubble.bot table{border-collapse:collapse;font-size:13px;display:block;overflow-x:auto;max-width:100%;margin:0 0 8px}
.ai-bubble.bot th,.ai-bubble.bot td{border:1px solid #ddd;padding:4px 8px;text-align:left}
.ai-bubble.bot code{background:#f1f1f1;border-radius:4px;padding:1px 4px;font-size:13px}
.ai-bubble.bot blockquote{margin:0 0 8px;padding-left:10px;border-left:3px solid #ddd;color:#555}
.ai-bubble-wrap time{font-size:11px;color:#aaa;margin-top:3px}
.ai-dots{display:inline-flex;gap:4px;align-items:center;height:22px}
.ai-dots i{width:7px;height:7px;border-radius:50%;background:#999;opacity:.35;animation:aiDot 1.2s infinite ease-in-out}
.ai-dots i:nth-child(2){animation-delay:.2s}.ai-dots i:nth-child(3){animation-delay:.4s}
.ai-note{text-align:center;font-size:13px;color:#666;background:#f6f6f6;border-radius:10px;padding:8px 12px}
.ai-foot{padding:8px 12px max(10px,env(safe-area-inset-bottom));border-top:1px solid #eee;background:#fff}
.ai-lead{display:flex;flex-direction:column;gap:8px;margin-bottom:8px}
.ai-lead input:not([type=checkbox]){border:1px solid #d9d9d9;border-radius:10px;padding:9px 12px;font-size:16px}
.ai-lead label{display:flex;gap:8px;font-size:12px;color:#666}
.ai-lead button{border:none;border-radius:10px;background:#C8102E;color:#fff;padding:10px;cursor:pointer;font-size:14px}
.ai-inputbox{display:flex;align-items:flex-end;gap:8px;border:1px solid #d9d9d9;border-radius:22px;padding:6px 6px 6px 14px;background:#fff}
.ai-inputbox:focus-within{border-color:#999}
.ai-inputbox textarea{flex:1;border:none;outline:none;resize:none;font:inherit;font-size:16px;line-height:1.4;max-height:140px;padding:6px 0;background:transparent}
.ai-send{width:34px;height:34px;border-radius:50%;border:none;background:#C8102E;color:#fff;cursor:pointer;font-size:14px;flex-shrink:0}
.ai-send:disabled{background:#ddd;cursor:default}
.ai-disclaimer{font-size:11px;color:#999;text-align:center;margin-top:6px}
.ai-link{border:none;background:none;color:#C8102E;cursor:pointer;font:inherit;font-size:inherit;text-decoration:underline;padding:0}
@keyframes aiSlide{from{transform:translateX(30px);opacity:0}to{transform:none;opacity:1}}
@keyframes aiFade{from{opacity:0}to{opacity:1}}
@keyframes aiDot{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
@media (max-width:640px){.ai-backdrop{display:none}.ai-panel{width:100vw;height:100dvh;box-shadow:none}}
`
