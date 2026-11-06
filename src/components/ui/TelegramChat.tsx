'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import { usePathname } from 'next/navigation'
import { formatPhone, normalizePhone } from '@/lib/phone'
import { useUI } from '@/context/UIContext'
import { useAiEnabled } from '@/modules/ai/ui/useAiEnabled'

interface Message {
  id: string
  text: string
  from: 'visitor' | 'manager'
  ts: number
}

function genSessionId() {
  return Math.random().toString(36).slice(2, 10)
}

function getOrCreateSession(): string {
  if (typeof window === 'undefined') return ''
  let sid = sessionStorage.getItem('plt_chat_sid')
  if (!sid) { sid = genSessionId(); sessionStorage.setItem('plt_chat_sid', sid) }
  return sid
}

// Где писал посетитель — уходит менеджеру в Telegram ссылкой (для товара — на карточку)
// Постоянный ID браузера (живёт между визитами) — по нему чат и CRM «узнают» человека.
// Дублируем в куку, чтобы формы заказа/обратного звонка тоже попадали в карточку клиента.
function getVid(): string {
  if (typeof window === 'undefined') return ''
  try {
    let vid = localStorage.getItem('plt_vid')
    if (!vid) { vid = genSessionId() + genSessionId(); localStorage.setItem('plt_vid', vid) }
    document.cookie = `plt_vid=${vid}; max-age=31536000; path=/; SameSite=Lax`
    return vid
  } catch { return '' }
}

function pageContext() {
  if (typeof window === 'undefined') return {}
  return { page: location.pathname, pageTitle: document.title || '', vid: getVid() }
}

// UTM-метки / клик из Директа запоминаем на сессию — откуда пришёл человек
function readUtm(): string {
  try {
    const saved = sessionStorage.getItem('plt_utm')
    if (saved != null) return saved
    const q = new URLSearchParams(location.search)
    let utm = [q.get('utm_source'), q.get('utm_medium'), q.get('utm_campaign')].filter(Boolean).join('/')
    if (!utm && q.get('yclid')) utm = 'yandex-direct'
    sessionStorage.setItem('plt_utm', utm)
    return utm
  } catch { return '' }
}

const MSGS_KEY = 'plt_chat_msgs'
const STARTED_KEY = 'plt_chat_started'

// Окно чата закрывается (размонтируется), а переписка должна жить — храним в sessionStorage
function readStoredMsgs(): Message[] {
  try { return JSON.parse(sessionStorage.getItem(MSGS_KEY) || '[]') } catch { return [] }
}
function writeStoredMsgs(list: Message[]) {
  try { sessionStorage.setItem(MSGS_KEY, JSON.stringify(list.slice(-60))) } catch {}
}

// Разрешение на системные уведомления просим в момент клика «отправить» (нужен жест пользователя)
function askNotifyPermission() {
  try {
    if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission().catch(() => {})
  } catch {}
}

// Короткий «дзынь» без аудиофайлов
function beep() {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ac = new AC()
    const o = ac.createOscillator(); const g = ac.createGain()
    o.type = 'sine'; o.frequency.value = 880
    g.gain.setValueAtTime(0.0001, ac.currentTime)
    g.gain.exponentialRampToValueAtTime(0.25, ac.currentTime + 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.4)
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.42)
    setTimeout(() => ac.close().catch(() => {}), 700)
  } catch {}
}

// ── Присутствие на сайте: «онлайн», страница, «печатает» ────────
const PING_MS = 20_000

function usePresence(chatOpen: boolean) {
  const pathname = usePathname()
  const typingUntil = useRef(0)
  const lastTypingPing = useRef(0)
  const typingOff = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chatOpenRef = useRef(chatOpen)
  chatOpenRef.current = chatOpen

  const ping = useCallback((gone = false) => {
    try {
      const sid = getOrCreateSession()
      if (!sid) return
      let first = Number(sessionStorage.getItem('plt_first'))
      if (!first) { first = Date.now(); sessionStorage.setItem('plt_first', String(first)) }
      let pages: { p: string; t: number }[] = []
      try { pages = JSON.parse(sessionStorage.getItem('plt_pages') || '[]') } catch {}
      const vid = getVid()
      const isFirst = !sessionStorage.getItem('plt_pinged')
      if (isFirst && !gone) sessionStorage.setItem('plt_pinged', '1')
      const body = JSON.stringify({
        sessionId: sid,
        vid,
        utm: readUtm(),
        first: isFirst,
        owner: localStorage.getItem('plt_owner') === '1',
        name: sessionStorage.getItem('plt_chat_name') || '',
        page: location.pathname,
        title: document.title || '',
        pages,
        firstSeen: first,
        ref: document.referrer ? new URL(document.referrer).hostname : '',
        typing: Date.now() < typingUntil.current,
        chatOpen: chatOpenRef.current,
        visible: document.visibilityState === 'visible',
        gone,
      })
      if (gone && navigator.sendBeacon) {
        navigator.sendBeacon('/api/chat/ping', new Blob([body], { type: 'application/json' }))
      } else {
        fetch('/api/chat/ping', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {})
      }
    } catch {}
  }, [])

  // смена страницы → запоминаем путь и сразу сообщаем
  useEffect(() => {
    try {
      let pages: { p: string; t: number }[] = []
      try { pages = JSON.parse(sessionStorage.getItem('plt_pages') || '[]') } catch {}
      if (pages[pages.length - 1]?.p !== pathname) {
        pages.push({ p: pathname, t: Date.now() })
        sessionStorage.setItem('plt_pages', JSON.stringify(pages.slice(-8)))
      }
    } catch {}
    ping()
  }, [pathname, ping])

  useEffect(() => { ping() }, [chatOpen, ping])

  useEffect(() => {
    const iv = setInterval(() => ping(), PING_MS)
    const onVis = () => ping()
    const onHide = () => ping(true)
    const onTyping = () => {
      const now = Date.now()
      typingUntil.current = now + 4000
      if (now - lastTypingPing.current > 2500) { lastTypingPing.current = now; ping() }
      if (typingOff.current) clearTimeout(typingOff.current)
      typingOff.current = setTimeout(() => ping(), 4500) // «перестал печатать»
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pagehide', onHide)
    window.addEventListener('plt-typing', onTyping)
    return () => {
      clearInterval(iv)
      if (typingOff.current) clearTimeout(typingOff.current)
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('plt-typing', onTyping)
    }
  }, [ping])
}

// ── Callback form ──────────────────────────────────────────────
function CallbackForm({ onClose }: { onClose: () => void }) {
  const [phone, setPhone] = useState('')
  const [name, setName] = useState('')
  const [sent, setSent] = useState(false)
  const [sending, setSending] = useState(false)

  const send = async () => {
    const norm = normalizePhone(phone)
    if (!norm) return
    setSending(true)
    try {
      const res = await fetch('/api/order/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: formatPhone(norm), product: `Обратный звонок из чата. Имя: ${name || 'не указано'}` }),
      })
      if (!res.ok) { setSending(false); return }
      setSent(true)
    } catch {}
    setSending(false)
  }

  if (sent) return (
    <div style={{ padding: '32px 20px', textAlign: 'center' }}>
      <div style={{ fontSize: 48, marginBottom: 12 }}>✅</div>
      <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>Заявка принята!</div>
      <div style={{ color: '#7B7772', fontSize: 14 }}>Перезвоним в течение 15 минут</div>
      <button onClick={onClose} style={{
        marginTop: 20, padding: '10px 24px', background: '#C8102E',
        color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, cursor: 'pointer',
      }}>Закрыть</button>
    </div>
  )

  return (
    <div style={{ padding: '20px' }}>
      <div style={{ fontWeight: 700, fontSize: 15.5, marginBottom: 4 }}>Обратный звонок</div>
      <div style={{ fontSize: 13, color: '#7B7772', marginBottom: 16 }}>Перезвоним в течение 15 минут</div>
      <input
        value={name} onChange={e => setName(e.target.value)}
        placeholder="Ваше имя"
        style={{ width: '100%', border: '1px solid #e4e1da', borderRadius: 10, padding: '10px 12px', fontSize: 14, outline: 'none', marginBottom: 10, boxSizing: 'border-box' }}
      />
      <input
        value={phone} onChange={e => setPhone(formatPhone(e.target.value))}
        onFocus={() => { if (!phone) setPhone('+7') }}
        placeholder="+7 (___) ___-__-__" inputMode="tel"
        style={{ width: '100%', border: '1px solid #e4e1da', borderRadius: 10, padding: '10px 12px', fontSize: 14, outline: 'none', marginBottom: 14, boxSizing: 'border-box' }}
      />
      <button onClick={send} disabled={!normalizePhone(phone) || sending} style={{
        width: '100%', padding: '12px', background: '#C8102E', color: '#fff',
        border: 'none', borderRadius: 10, fontWeight: 700, fontSize: 15, cursor: 'pointer',
        opacity: normalizePhone(phone) && !sending ? 1 : 0.5,
      }}>{sending ? 'Отправляем...' : 'Перезвоните мне'}</button>
    </div>
  )
}

// ── Chat window ────────────────────────────────────────────────
function ChatWindow({ prefill, prefillNonce, autoSend, onStatus }: { prefill: string; prefillNonce: number; autoSend: boolean; onStatus: (s: { online: boolean; typing: boolean }) => void }) {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [name, setName] = useState('')
  const [nameSet, setNameSet] = useState(false)
  const [managerTyping, setManagerTyping] = useState(false)
  const [readAt, setReadAt] = useState(0)
  const bottomRef = useRef<HTMLDivElement>(null)
  const sessionId = useRef<string>('')
  const lastIdRef = useRef<number>(0)
  const seenIds = useRef<Set<string>>(new Set())

  useEffect(() => {
    sessionId.current = getOrCreateSession()
    const saved = sessionStorage.getItem('plt_chat_lastId')
    if (saved) lastIdRef.current = parseInt(saved)
    const n = sessionStorage.getItem('plt_chat_name')
    const stored = readStoredMsgs()
    stored.forEach(m => seenIds.current.add(m.id))
    if (stored.length) setMessages(stored)
    if (n && !(prefillNonce > 0 && prefill)) {
      setName(n); setNameSet(true)
      if (!stored.length) setMessages([{ id: 'welcome', text: `Привет, ${n}! 👋 Напишите вопрос — ответим в течение нескольких минут.`, from: 'manager', ts: Date.now() }])
    }
  }, [])

  // Сохраняем переписку, чтобы после закрытия/открытия окна она не пропадала
  useEffect(() => { if (messages.length) writeStoredMsgs(messages) }, [messages])

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, managerTyping])

  // Пресет-вопрос с карточки товара ("Ask Kev") — подставляем текст в поле
  // ввода. Если имя ещё не введено, текст просто ждёт в input и появится
  // в поле сообщения сразу после того, как посетитель представится.
  useEffect(() => {
    if (!(prefillNonce > 0 && prefill)) return
    if (!autoSend) { setInput(prefill); return }
    // Быстрый вопрос — сразу уходит менеджеру в Telegram, имя не спрашиваем
    const n = sessionStorage.getItem('plt_chat_name') || name.trim() || 'Гость'
    const sid = sessionId.current || getOrCreateSession()
    sessionId.current = sid
    try { sessionStorage.setItem('plt_chat_name', n); sessionStorage.setItem(STARTED_KEY, '1') } catch {}
    askNotifyPermission()
    setName(n); setNameSet(true)
    setMessages(prev => [
      ...(prev.some(m => m.id === 'welcome') ? [] : [{ id: 'welcome', text: `Привет, ${n}! 👋 Ваш вопрос отправлен — ответим в течение нескольких минут.`, from: 'manager' as const, ts: Date.now() }]),
      ...prev.filter(m => m.id !== 'welcome'),
      { id: `vis-${Date.now()}`, text: prefill, from: 'visitor' as const, ts: Date.now() },
    ])
    fetch('/api/chat/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: prefill, sessionId: sid, name: n, ...pageContext() }),
    }).catch(() => {})
  }, [prefillNonce, prefill])

  useEffect(() => {
    if (!nameSet) return
    const poll = async () => {
      try {
        const res = await fetch(`/api/chat/poll?sessionId=${sessionId.current}&lastId=${lastIdRef.current}`)
        const data = await res.json()
        setManagerTyping(!!data.managerTyping)
        if (typeof data.readAt === 'number') setReadAt(data.readAt)
        onStatus({ online: !!data.managerOnline, typing: !!data.managerTyping })
        if (data.lastId && data.lastId > lastIdRef.current) {
          lastIdRef.current = data.lastId
          sessionStorage.setItem('plt_chat_lastId', String(data.lastId))
        }
        if (data.messages?.length) {
          const newMsgs: Message[] = data.messages
            .filter((m: { text: string; ts: number; updateId: number }) => {
              const uid = `mgr-${m.updateId}`
              if (seenIds.current.has(uid)) return false
              seenIds.current.add(uid); return true
            })
            .map((m: { text: string; ts: number; updateId: number }) => ({
              id: `mgr-${m.updateId}`, text: m.text, from: 'manager' as const, ts: m.ts,
            }))
          if (newMsgs.length) setMessages(prev => [...prev, ...newMsgs])
        }
      } catch {}
    }
    poll()
    const iv = setInterval(poll, 3000)
    return () => clearInterval(iv)
  }, [nameSet])

  const startChat = () => {
    if (!name.trim()) return
    try { sessionStorage.setItem('plt_chat_name', name.trim()); sessionStorage.setItem(STARTED_KEY, '1') } catch {}
    askNotifyPermission()
    setNameSet(true)
    setMessages([{ id: 'welcome', text: `Привет, ${name.trim()}! 👋 Напишите вопрос — ответим в течение нескольких минут.`, from: 'manager', ts: Date.now() }])
  }

  const send = async () => {
    if (!input.trim() || sending) return
    const text = input.trim(); setInput(''); setSending(true)
    setMessages(prev => [...prev, { id: `vis-${Date.now()}`, text, from: 'visitor', ts: Date.now() }])
    try { sessionStorage.setItem(STARTED_KEY, '1') } catch {}
    try {
      await fetch('/api/chat/send', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, sessionId: sessionId.current, name, ...pageContext() }),
      })
    } catch {}
    setSending(false)
  }

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); nameSet ? send() : startChat() }
  }
  const fmt = (ts: number) => new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })

  // Статус для посетителя: оператор печатает / прочитал и отвечает / сообщение доставлено.
  // «Печатает» приходит из админки чата; ответы из Telegram такого сигнала не дают,
  // поэтому там честно показываем «доставлено / прочитано, подождите».
  const lastReal = [...messages].reverse().find(m => m.id !== 'welcome')
  const waitingText = managerTyping
    ? 'Оператор печатает…'
    : lastReal && lastReal.from === 'visitor'
      ? (readAt >= lastReal.ts ? 'Оператор прочитал сообщение и отвечает, подождите…' : 'Сообщение доставлено. Оператор скоро ответит, подождите…')
      : ''

  return (
    <>
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px', background: '#f5f5f5', display: 'flex', flexDirection: 'column', gap: 8 }}>
        {!nameSet ? (
          <div style={{ textAlign: 'center', color: '#7B7772', fontSize: 14, marginTop: 30 }}>
            <div style={{ fontSize: 36, marginBottom: 10 }}>👋</div>
            <div style={{ fontWeight: 700, marginBottom: 6, color: '#1A1916' }}>Напишите нам!</div>
            <div>Введите ваше имя, чтобы начать чат</div>
          </div>
        ) : messages.map(m => (
          <div key={m.id} style={{ display: 'flex', justifyContent: m.from === 'visitor' ? 'flex-end' : 'flex-start' }}>
            <div style={{
              maxWidth: '80%',
              background: m.from === 'visitor' ? 'linear-gradient(135deg,#229ED9,#1a7fad)' : '#fff',
              color: m.from === 'visitor' ? '#fff' : '#1A1916',
              borderRadius: m.from === 'visitor' ? '16px 16px 4px 16px' : '16px 16px 16px 4px',
              padding: '8px 12px', fontSize: 14, lineHeight: 1.5, boxShadow: '0 1px 4px rgba(0,0,0,.1)',
            }}>
              <div>{m.text}</div>
              <div style={{ fontSize: 11, opacity: 0.6, marginTop: 3, textAlign: 'right' }}>{fmt(m.ts)}{m.from === 'visitor' && (readAt >= m.ts ? ' ✓✓' : ' ✓')}</div>
            </div>
          </div>
        ))}
        {nameSet && waitingText && (
          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <div style={{ background: '#fff', borderRadius: '16px 16px 16px 4px', padding: '8px 14px', fontSize: 13, color: '#7B7772', boxShadow: '0 1px 4px rgba(0,0,0,.1)', display: 'flex', alignItems: 'center', gap: 8, maxWidth: '85%' }}>
              <span className="plt-dots" aria-hidden><i /><i /><i /></span>
              <span>{waitingText}</span>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <div style={{ padding: '10px 12px', background: '#fff', borderTop: '1px solid #eee', display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        {!nameSet ? (
          <>
            <input value={name} onChange={e => setName(e.target.value)} onKeyDown={handleKey}
              placeholder="Ваше имя..."
              style={{ flex: 1, border: '1px solid #e4e1da', borderRadius: 10, padding: '10px 12px', fontSize: 14, outline: 'none' }} />
            <button onClick={startChat} disabled={!name.trim()} style={{
              background: '#229ED9', border: 'none', color: '#fff', width: 38, height: 38,
              borderRadius: 10, fontSize: 18, cursor: 'pointer', opacity: name.trim() ? 1 : 0.5,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>→</button>
          </>
        ) : (
          <>
            <textarea value={input} onChange={e => { setInput(e.target.value); if (e.target.value) window.dispatchEvent(new Event('plt-typing')) }} onKeyDown={handleKey}
              placeholder="Написать сообщение..." rows={1}
              style={{ flex: 1, border: '1px solid #e4e1da', borderRadius: 10, padding: '10px 12px', fontSize: 14, outline: 'none', resize: 'none', maxHeight: 80, overflowY: 'auto' }} />
            <button onClick={send} disabled={!input.trim() || sending} style={{
              background: '#229ED9', border: 'none', color: '#fff', width: 38, height: 38,
              borderRadius: 10, fontSize: 16, cursor: 'pointer',
              opacity: input.trim() && !sending ? 1 : 0.5,
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            }}>▲</button>
          </>
        )}
      </div>
      <div style={{ textAlign: 'center', fontSize: 11, color: '#aaa', padding: '4px 0 8px' }}>Powered by Telegram · PLATFORMA</div>
    </>
  )
}

// ── Main widget ────────────────────────────────────────────────
type Panel = 'chat' | 'callback' | null

export function TelegramChat() {
  const ctx = useUI()
  const aiOn = useAiEnabled()
  const [menuOpen, setMenuOpen] = useState(false)
  const [panel, setPanel] = useState<Panel>(null)
  const [unread, setUnread] = useState(0)
  const [mgr, setMgr] = useState<{ online: boolean; typing: boolean } | null>(null)
  usePresence(panel === 'chat')


  const [preview, setPreview] = useState('')
  const openPanel = (p: Panel) => { setPanel(p); setMenuOpen(false); if (p === 'chat') { setUnread(0); setPreview('') } }

  // Пока окно чата закрыто, ответы менеджера всё равно надо ловить:
  // бейдж на кнопке, «дзынь», мигающий заголовок вкладки, системное уведомление, плашка с текстом.
  const openRef = useRef(openPanel)
  useEffect(() => { openRef.current = openPanel })
  useEffect(() => {
    if (panel === 'chat') return
    let stop = false
    const tick = async () => {
      try {
        const sid = sessionStorage.getItem('plt_chat_sid')
        if (!sid || !sessionStorage.getItem(STARTED_KEY)) return
        const lastId = parseInt(sessionStorage.getItem('plt_chat_lastId') || '0') || 0
        const res = await fetch(`/api/chat/poll?sessionId=${sid}&lastId=${lastId}`)
        const data = await res.json()
        if (stop) return
        if (data.lastId && data.lastId > lastId) sessionStorage.setItem('plt_chat_lastId', String(data.lastId))
        const fresh: { text: string; ts: number; updateId: number }[] = data.messages ?? []
        if (!fresh.length) return
        const stored = readStoredMsgs()
        const known = new Set(stored.map(m => m.id))
        const add: Message[] = fresh
          .filter(m => !known.has(`mgr-${m.updateId}`))
          .map(m => ({ id: `mgr-${m.updateId}`, text: m.text, from: 'manager' as const, ts: m.ts }))
        if (!add.length) return
        writeStoredMsgs([...stored, ...add])
        setUnread(u => u + add.length)
        const last = add[add.length - 1].text
        setPreview(last.length > 90 ? last.slice(0, 90) + '…' : last)
        beep()
        try {
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
            const n = new Notification('Менеджер PLATFORMA ответил', { body: last, tag: 'plt-chat' })
            n.onclick = () => { window.focus(); openRef.current('chat'); n.close() }
          }
        } catch {}
      } catch {}
    }
    const iv = setInterval(tick, 5000)
    const first = setTimeout(tick, 800)
    return () => { stop = true; clearInterval(iv); clearTimeout(first) }
  }, [panel])

  // Мигающий заголовок вкладки, пока есть непрочитанные
  useEffect(() => {
    if (unread <= 0 || panel === 'chat') return
    const orig = document.title
    let on = false
    const iv = setInterval(() => { on = !on; document.title = on ? '💬 Новый ответ — PLATFORMA' : orig }, 1000)
    return () => { clearInterval(iv); document.title = orig }
  }, [unread, panel])
  const closeAll = () => { setPanel(null); setMenuOpen(false); ctx.closeChat() }

  // Внешние запросы на открытие чата (например, пресет-вопросы на странице
  // товара через useUI().openChat(text)) — открываем панель чата и сбрасываем
  // счётчик непрочитанных, как при обычном клике по FAB.
  useEffect(() => {
    if (ctx.chatOpen) openPanel('chat')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.chatNonce])

  const MENU_ITEMS = [
    ...(aiOn ? [{ id: 'ai', icon: '✦', label: 'ИИ-консультант', color: '#C8102E', action: () => { setMenuOpen(false); ctx.openAi() } }] : []),
    { id: 'chat', icon: '💬', label: 'Написать в чат', color: '#229ED9', action: () => openPanel('chat') },
    { id: 'callback', icon: '📞', label: 'Обратный звонок', color: '#27ae60', action: () => openPanel('callback') },
    { id: 'tg', icon: '✈️', label: 'Telegram', color: '#229ED9', action: () => { window.open('https://t.me/bot_pumpdump_bot', '_blank'); setMenuOpen(false) } },
  ]

  return (
    <>
      <style>{`
        @keyframes chatIn{from{opacity:0;transform:translateY(20px) scale(.95)}to{opacity:1;transform:translateY(0) scale(1)}}
        .plt-dots{display:inline-flex;gap:3px;align-items:center}
        .plt-dots i{width:6px;height:6px;border-radius:50%;background:#229ED9;opacity:.35;animation:pltDot 1.2s infinite ease-in-out}
        .plt-dots i:nth-child(2){animation-delay:.2s}
        .plt-dots i:nth-child(3){animation-delay:.4s}
        @keyframes pltDot{0%,80%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}
        @keyframes menuItemIn{from{opacity:0;transform:translateX(20px)}to{opacity:1;transform:translateX(0)}}
      `}</style>

      {/* FAB */}
      <button
        onClick={() => { if (panel) closeAll(); else setMenuOpen(o => !o) }}
        aria-label="Связаться с нами"
        style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 600,
          width: 56, height: 56, borderRadius: '50%',
          background: panel || menuOpen ? '#555' : 'linear-gradient(135deg,#C8102E,#a00d25)',
          border: 'none', color: '#fff', fontSize: 24, cursor: 'pointer',
          boxShadow: '0 4px 20px rgba(0,0,0,.3)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          transition: 'background .2s, transform .2s',
        }}
      >
        {panel || menuOpen ? '✕' : '💬'}
        {unread > 0 && !panel && !menuOpen && (
          <span style={{
            position: 'absolute', top: -4, right: -4, background: '#e74c3c', color: '#fff',
            fontSize: 12, fontWeight: 700, minWidth: 18, height: 18, borderRadius: 9,
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px',
          }}>{unread}</span>
        )}
      </button>

      {/* Плашка с текстом нового ответа над кнопкой */}
      {preview && unread > 0 && !panel && !menuOpen && (
        <button
          onClick={() => openPanel('chat')}
          style={{
            position: 'fixed', bottom: 90, right: 24, zIndex: 599, maxWidth: 'min(300px, calc(100vw - 48px))',
            background: '#fff', border: 'none', borderRadius: 16, padding: '12px 14px', textAlign: 'left',
            boxShadow: '0 8px 30px rgba(0,0,0,.22)', cursor: 'pointer', animation: 'chatIn .3s both',
          }}
        >
          <div style={{ fontSize: 12, color: '#229ED9', fontWeight: 700, marginBottom: 3 }}>Менеджер PLATFORMA</div>
          <div style={{ fontSize: 13.5, color: '#1A1916', lineHeight: 1.4 }}>{preview}</div>
        </button>
      )}

      {/* Radial menu */}
      {menuOpen && !panel && (
        <div style={{ position: 'fixed', bottom: 90, right: 24, zIndex: 599, display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'flex-end' }}>
          {MENU_ITEMS.map((item, i) => (
            <button key={item.id} onClick={item.action} style={{
              display: 'flex', alignItems: 'center', gap: 10,
              background: '#fff', border: 'none', borderRadius: 28,
              padding: '10px 16px 10px 12px',
              boxShadow: '0 4px 20px rgba(0,0,0,.18)',
              cursor: 'pointer', whiteSpace: 'nowrap',
              animation: `menuItemIn .25s ${i * 0.06}s both`,
            }}>
              <span style={{
                width: 34, height: 34, borderRadius: '50%',
                background: item.color, color: '#fff', fontSize: 16,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                flexShrink: 0,
              }}>{item.icon}</span>
              <span style={{ fontWeight: 600, fontSize: 14, color: '#1A1916' }}>{item.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Panel window */}
      {panel && (
        <div style={{
          position: 'fixed', bottom: 90, right: 24, zIndex: 600,
          width: 340, maxWidth: 'calc(100vw - 32px)',
          height: panel === 'callback' ? 'auto' : 480,
          borderRadius: 20, background: '#fff',
          boxShadow: '0 12px 60px rgba(0,0,0,.25)',
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          animation: 'chatIn .3s cubic-bezier(0.22,1,0.36,1)',
        }}>
          {/* Header */}
          <div style={{
            background: panel === 'callback'
              ? 'linear-gradient(135deg,#27ae60,#1e8449)'
              : 'linear-gradient(135deg,#229ED9,#1a7fad)',
            padding: '14px 16px', color: '#fff',
            display: 'flex', alignItems: 'center', gap: 10,
          }}>
            <div style={{
              width: 40, height: 40, borderRadius: '50%', background: 'rgba(255,255,255,.2)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 20,
            }}>
              {panel === 'callback' ? '📞' : '👷'}
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 700, fontSize: 15 }}>
                {panel === 'callback' ? 'Обратный звонок' : 'Оператор PLATFORMA'}
              </div>
              <div style={{ fontSize: 12, opacity: 0.85 }}>
                {panel === 'callback' ? 'Перезвоним в течение 15 минут' : mgr?.typing ? 'оператор печатает…' : mgr == null ? 'Ответим в течение нескольких минут' : mgr.online ? 'Онлайн · ответим за 5 мин' : 'Сейчас не в сети · ответим позже'}
              </div>
            </div>
            <button onClick={closeAll} style={{
              background: 'rgba(255,255,255,.2)', border: 'none', color: '#fff',
              width: 28, height: 28, borderRadius: '50%', fontSize: 15, cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>✕</button>
          </div>

          {panel === 'callback' ? (
            <CallbackForm onClose={closeAll} />
          ) : (
            <ChatWindow prefill={ctx.chatPrefill} prefillNonce={ctx.chatNonce} autoSend={ctx.chatAutoSend} onStatus={setMgr} />
          )}
        </div>
      )}
    </>
  )
}
