// Отдельный процесс pm2: получает ответы менеджера из Telegram через getUpdates (не webhook).
// Нужен из-за того, что входящие соединения от серверов Telegram до этого VDS не проходят
// ("Connection timed out" в getWebhookInfo), хотя исходящие запросы (через ретранслятор,
// см. TG_API_BASE/TG_RELAY_KEY) работают нормально. getUpdates — это тоже исходящий запрос
// с сервера наружу, поэтому идёт тем же путём, что и отправка сообщений.
//
// Что делает процесс:
//  1) ответ менеджера на сообщение «Чат с сайта» → в чат на сайте (как раньше);
//  2) нажатия кнопок под карточкой заказа (быстрый ответ клиенту): черновик из шаблона,
//     правка черновика ответом, ссылки WhatsApp/Telegram по номеру из заявки;
//  3) пересылка заказа партнёру (второй бот TG_TOKEN_2 / чат TG_CHAT_ID_2) и возврат его ответа менеджеру.
const fs = require('fs')
const path = require('path')
const qr = require('./qr-lib')

const ENV_PATH = process.env.TG_POLLER_ENV || path.join(__dirname, '..', '.env.local')
function loadEnv() {
  const env = {}
  for (const line of fs.readFileSync(ENV_PATH, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return env
}

const env = loadEnv()
const TG_TOKEN = env.TG_TOKEN || ''
const TG_CHAT_ID = String(env.TG_CHAT_ID || '')
const TG_TOKEN_2 = env.TG_TOKEN_2 || ''
const TG_CHAT_ID_2 = String(env.TG_CHAT_ID_2 || '')
const TG_API_BASE = (env.TG_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '')
const TG_RELAY_KEY = env.TG_RELAY_KEY || ''
const KV_URL = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '')
const KV_TOKEN = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || ''
const SIGNATURE = env.QR_SIGNATURE || '— PLATFORMA, platforma-msk.ru'
// Партнёр подключён, если задан его бот и чат, и это не тот же чат, что у менеджера
const PARTNER_ON = Boolean(TG_TOKEN_2 && TG_CHAT_ID_2 && TG_CHAT_ID_2 !== TG_CHAT_ID)
// Второй цикл getUpdates нужен только если у партнёра отдельный бот
const SECOND_LOOP = PARTNER_ON && TG_TOKEN_2 !== TG_TOKEN
const DAY = 86400

if (!TG_TOKEN) { console.error('[tg-poller] TG_TOKEN не задан, выхожу'); process.exit(1) }
if (!KV_URL || !KV_TOKEN) { console.error('[tg-poller] KV не настроен, выхожу'); process.exit(1) }

function tgUrl(method, token = TG_TOKEN) { return `${TG_API_BASE}/bot${token}/${method}` }
function relayHeaders(extra) { return TG_RELAY_KEY ? { ...extra, 'x-relay-key': TG_RELAY_KEY } : extra }

// Вызов метода Bot API. Не бросает исключение при ошибке Telegram — возвращает {ok:false,...}
async function tgCall(method, payload, token = TG_TOKEN) {
  try {
    const res = await fetch(tgUrl(method, token), {
      method: 'POST',
      headers: relayHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    })
    const data = await res.json().catch(() => ({ ok: false }))
    if (!data.ok) console.error(`[tg-poller] ${method} error:`, JSON.stringify(data).slice(0, 300))
    return data
  } catch (e) {
    console.error(`[tg-poller] ${method} failed:`, e?.message || e)
    return { ok: false }
  }
}

async function kvFetch(p) {
  const res = await fetch(`${KV_URL}${p}`, { headers: { Authorization: `Bearer ${KV_TOKEN}` } })
  if (!res.ok) throw new Error(`KV ${res.status}`)
  return res.json()
}
async function kvGet(key) {
  const data = await kvFetch(`/get/${encodeURIComponent(key)}`)
  if (data?.result == null) return null
  try { return JSON.parse(data.result) } catch { return null }
}
async function kvSet(key, value) {
  const encoded = encodeURIComponent(JSON.stringify(value))
  await kvFetch(`/set/${encodeURIComponent(key)}/${encoded}`)
}
async function kvSetEx(key, value, ttlSec) {
  const encoded = encodeURIComponent(JSON.stringify(value))
  await kvFetch(`/set/${encodeURIComponent(key)}/${encoded}/EX/${ttlSec}`)
}
async function kvDel(key) {
  await kvFetch(`/del/${encodeURIComponent(key)}`)
}

// Совпадает с логикой src/app/api/chat/webhook/route.ts — держать в синхроне при правках.
const sidFromReply = (t) => t.match(/Сессия:\s*`?([a-z0-9]+)`?/i)?.[1]?.toLowerCase() ?? null

// ---------------------------------------------------------------------------
// Быстрый ответ клиенту
// ---------------------------------------------------------------------------

const draftKey = (chatId, msgId) => `qd:${chatId}:${msgId}`
const partnerKey = (chatId, msgId) => `pm:${chatId}:${msgId}`

async function answerCb(id, text, alert) {
  await tgCall('answerCallbackQuery', { callback_query_id: id, ...(text ? { text, show_alert: Boolean(alert) } : {}) })
}

// Отправляет черновик ответным сообщением под карточкой и запоминает его в KV
async function sendDraft(chatId, replyToMsgId, lead, text) {
  const r = await tgCall('sendMessage', {
    chat_id: chatId,
    text: qr.draftMessage(lead, text),
    parse_mode: 'HTML',
    reply_to_message_id: replyToMsgId,
    allow_sending_without_reply: true,
    reply_markup: qr.draftKeyboard(lead, text),
  })
  const mid = r?.result?.message_id
  if (!mid) return false
  await kvSetEx(draftKey(chatId, mid), { leadId: lead.id, text }, 7 * DAY)
  return true
}

async function handleCallback(cq) {
  const chatId = String(cq.message?.chat?.id ?? '')
  const msgId = cq.message?.message_id
  // Кнопки работают только в чате менеджера
  if (!chatId || chatId !== TG_CHAT_ID) { await answerCb(cq.id); return }
  const data = String(cq.data || '')

  if (data === 'qd:del') {
    await tgCall('deleteMessage', { chat_id: chatId, message_id: msgId })
    await kvDel(draftKey(chatId, msgId)).catch(() => {})
    await answerCb(cq.id)
    return
  }

  const m = data.match(/^qr:([a-z]+):(.+)$/)
  if (!m) { await answerCb(cq.id); return }
  const action = m[1]
  const leadId = m[2]

  // Ответ партнёра → черновик клиенту: текст партнёра берём из самого сообщения (после пустой строки)
  if (action === 'pr') {
    const lead = await kvGet(`order:${leadId}`)
    if (!lead) { await answerCb(cq.id, 'Заказ не найден в журнале', true); return }
    const body = String(cq.message?.text || '').split('\n\n').slice(1).join('\n\n').trim()
    const text = qr.buildDraft('partner', lead, { partnerText: body, signature: SIGNATURE })
    const ok = await sendDraft(chatId, msgId, lead, text)
    await answerCb(cq.id, ok ? '' : 'Не получилось создать черновик', !ok)
    return
  }

  const lead = await kvGet(`order:${leadId}`)
  if (!lead) { await answerCb(cq.id, 'Заказ не найден в журнале (/admin/orders)', true); return }

  if (action === 'ptxt') {
    // Текст для ручной пересылки партнёру (если он не подключён к боту)
    await tgCall('sendMessage', { chat_id: chatId, text: qr.partnerText(lead), reply_to_message_id: msgId, allow_sending_without_reply: true })
    await answerCb(cq.id)
    return
  }

  if (action === 'partner') {
    if (!PARTNER_ON) { await answerCb(cq.id, 'Партнёрский бот не настроен (TG_TOKEN_2 / TG_CHAT_ID_2)', true); return }
    const flag = `qpf:${leadId}`
    if (await kvGet(flag)) { await answerCb(cq.id, 'Этот заказ уже отправлен партнёру', true); return }
    const r = await tgCall('sendMessage', { chat_id: TG_CHAT_ID_2, text: qr.partnerText(lead) }, TG_TOKEN_2)
    const mid = r?.result?.message_id
    if (!mid) { await answerCb(cq.id, 'Партнёру не отправилось — проверь бота партнёра', true); return }
    await kvSetEx(partnerKey(TG_CHAT_ID_2, mid), { leadId, owner: TG_CHAT_ID }, 14 * DAY)
    await kvSetEx(flag, 1, 14 * DAY)
    await tgCall('sendMessage', {
      chat_id: chatId, text: `➡️ Заказ №${qr.shortId(leadId)} отправлен партнёру. Его ответ придёт сюда.`,
      reply_to_message_id: msgId, allow_sending_without_reply: true,
    })
    await answerCb(cq.id, 'Отправлено партнёру')
    return
  }

  if (['oos', 'alt', 'ok', 'eta', 'own'].includes(action)) {
    const text = qr.buildDraft(action, lead, { signature: SIGNATURE })
    const ok = await sendDraft(chatId, msgId, lead, text)
    await answerCb(cq.id, ok ? '' : 'Не получилось создать черновик', !ok)
    return
  }
  await answerCb(cq.id)
}

// Ответ менеджера на сообщение с черновиком → правка черновика. true, если сообщение обработано.
async function handleDraftReply(msg) {
  const chatId = String(msg.chat?.id ?? '')
  const replyId = msg.reply_to_message?.message_id
  if (!replyId || chatId !== TG_CHAT_ID || !msg.text) return false
  const draft = await kvGet(draftKey(chatId, replyId))
  if (!draft) return false
  const lead = await kvGet(`order:${draft.leadId}`)
  if (!lead) return false
  const text = qr.applyReply(draft.text, msg.text)
  if (!text) return true
  await kvSetEx(draftKey(chatId, replyId), { leadId: draft.leadId, text }, 7 * DAY)
  await tgCall('editMessageText', {
    chat_id: chatId,
    message_id: replyId,
    text: qr.draftMessage(lead, text),
    parse_mode: 'HTML',
    reply_markup: qr.draftKeyboard(lead, text),
  })
  // Убираем реплику менеджера, чтобы чат не разрастался (в личке бот может удалять входящие; иначе молча пропускаем)
  await tgCall('deleteMessage', { chat_id: chatId, message_id: msg.message_id })
  return true
}

// Сообщение в чате партнёра: если это ответ (reply) на нашу заявку — переправляем менеджеру
async function handlePartnerMessage(msg) {
  const replyId = msg.reply_to_message?.message_id
  if (!replyId) return
  const link = await kvGet(partnerKey(String(msg.chat.id), replyId))
  if (!link) return
  const body = (msg.text || msg.caption || '').trim()
  const who = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ')
  const text = body || '(вложение без текста — посмотри в чате партнёра)'
  await tgCall('sendMessage', {
    chat_id: link.owner || TG_CHAT_ID,
    text: `📨 Ответ партнёра по заказу №${qr.shortId(link.leadId)}${who ? ` (${who})` : ''}\n\n${text}`,
    reply_markup: body ? { inline_keyboard: [[{ text: '✍️ Ответить клиенту', callback_data: `qr:pr:${link.leadId}` }]] } : undefined,
  })
}

// ---------------------------------------------------------------------------
// Основной разбор обновлений
// ---------------------------------------------------------------------------

async function handleUpdate(upd, partnerOnly) {
  if (upd.callback_query) { if (!partnerOnly) await handleCallback(upd.callback_query); return }
  const msg = upd.message || upd.channel_post
  const text = msg?.text
  const chatId = String(msg?.chat?.id ?? '')
  if (PARTNER_ON && chatId === TG_CHAT_ID_2) { await handlePartnerMessage(msg); return }
  if (partnerOnly) return
  if (!text) return
  if (await handleDraftReply(msg)) return
  let session = null
  let body = text.trim()
  const replyTo = msg.reply_to_message?.text
  if (replyTo) session = sidFromReply(replyTo)
  if (!session) {
    const m = text.match(/^\/reply\s+([a-z0-9]+)\s+([\s\S]+)/i) || text.match(/^([a-z0-9]+):\s*([\s\S]+)/i)
    if (m) { session = m[1].toLowerCase(); body = m[2].trim() }
  }
  if (!session) return
  // Ровно как addManagerMessage в src/lib/chatStore.ts: updateId обязан расти и быть в миллисекундах,
  // иначе виджет (фильтр updateId > lastId) молча теряет ответ. Telegram update_id для этого НЕ годится.
  const ts = msg.date * 1000
  const key = `chat:${session}`
  const list = (await kvGet(key)) ?? []
  const last = list[list.length - 1]
  const updateId = Math.max(Date.now(), (last?.updateId ?? 0) + 1)
  list.push({ text: body, ts, updateId })
  await kvSet(key, list.slice(-50))
  // журнал переписки (админка /admin/chat) и «прочитано»
  const logKey = `chatlog:${session}`
  const log = (await kvGet(logKey)) ?? []
  const lastLog = log[log.length - 1]
  log.push({ id: Math.max(ts, (lastLog?.id ?? 0) + 1), from: 'manager', text: body, ts })
  await kvSet(logKey, log.slice(-100))
  await kvSetEx(`chatread:${session}`, Date.now(), 86400)
  console.log(`[tg-poller] сообщение записано: session=${session} tgUpdate=${upd.update_id}`)
}

function readOffset(file) {
  try { return parseInt(fs.readFileSync(file, 'utf8').trim()) || 0 } catch { return 0 }
}
function writeOffset(file, v) { try { fs.writeFileSync(file, String(v)) } catch {} }

async function tick(token, offset, partnerOnly) {
  const res = await fetch(tgUrl('getUpdates', token), {
    method: 'POST',
    headers: relayHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ offset, timeout: 25, allowed_updates: ['message', 'channel_post', 'callback_query'] }),
    signal: AbortSignal.timeout(35000),
  })
  const data = await res.json()
  if (!data.ok) { console.error('[tg-poller] getUpdates error:', JSON.stringify(data).slice(0, 300)); return offset }
  for (const upd of data.result || []) {
    try { await handleUpdate(upd, partnerOnly) } catch (e) { console.error('[tg-poller] handleUpdate error:', e) }
    offset = upd.update_id + 1
  }
  return offset
}

async function runLoop(token, offsetFile, partnerOnly, label) {
  // Снимаем webhook: getUpdates и webhook несовместимы (Telegram отвечает 409 при webhook активном).
  try {
    const r = await fetch(tgUrl('deleteWebhook', token), {
      method: 'POST', headers: relayHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ drop_pending_updates: false }), signal: AbortSignal.timeout(10000),
    })
    console.log(`[tg-poller:${label}] deleteWebhook:`, JSON.stringify(await r.json()))
  } catch (e) { console.error(`[tg-poller:${label}] deleteWebhook failed:`, e) }

  let offset = readOffset(offsetFile)
  console.log(`[tg-poller:${label}] старт, offset =`, offset)
  for (;;) {
    try {
      const next = await tick(token, offset, partnerOnly)
      if (next !== offset) { offset = next; writeOffset(offsetFile, offset) }
    } catch (e) {
      console.error(`[tg-poller:${label}] tick error:`, e?.message || e)
      await new Promise(r => setTimeout(r, 5000))
    }
  }
}

async function main() {
  const loops = [runLoop(TG_TOKEN, path.join(__dirname, '..', '.tg-poller-offset'), false, 'main')]
  if (SECOND_LOOP) loops.push(runLoop(TG_TOKEN_2, path.join(__dirname, '..', '.tg-poller-offset-2'), true, 'partner'))
  console.log(`[tg-poller] быстрые ответы включены; партнёр: ${PARTNER_ON ? (SECOND_LOOP ? 'отдельный бот' : 'тот же бот') : 'не настроен'}`)
  await Promise.all(loops)
}

if (require.main === module) main()
module.exports = { handleUpdate }
