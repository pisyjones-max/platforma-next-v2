// Хранилище диалогов консультанта в Redis. Привязка к посетителю (vid) или аккаунту.
//   ai:c:<cid>   JSON-метаданные диалога
//   ai:m:<cid>   список сообщений (RPUSH), хранится до 300 последних
//   ai:u:<owner> ZSET диалогов владельца (cid → updatedAt)
//   ai:idx       ZSET всех диалогов для админки
import { kvPipeline } from '@/lib/kv'

export type ConvStatus = 'new' | 'consulting' | 'interested' | 'waiting_manager' | 'purchased' | 'abandoned'
export interface ConvMeta {
  id: string
  owner: string               // vid анонимного посетителя (после авторизации/склейки может смениться)
  title: string
  status: ConvStatus
  createdAt: number
  updatedAt: number
  firstPage: string
  lastPage: string
  products: { p: string; title: string }[]   // какими товарами интересовался
  msgCount: number
  handoff: boolean            // true — подключился менеджер, ИИ молчит
}
export interface StoredMsg { id: number; role: 'user' | 'assistant' | 'manager'; text: string; ts: number }

const kMeta = (c: string) => `ai:c:${c}`
const kMsgs = (c: string) => `ai:m:${c}`
const kOwner = (o: string) => `ai:u:${o}`
const K_IDX = 'ai:idx'
export const CID_RE = /^[a-z0-9]{12,40}$/
const MSG_MAX = 300

const parse = <T>(raw: unknown): T | null => {
  if (typeof raw !== 'string') return null
  try { return JSON.parse(raw) as T } catch { return null }
}
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

async function saveMeta(m: ConvMeta) {
  await kvPipeline([
    ['SET', kMeta(m.id), JSON.stringify(m)],
    ['ZADD', kOwner(m.owner), m.updatedAt, m.id],
    ['ZADD', K_IDX, m.updatedAt, m.id],
  ])
}

export async function createConversation(owner: string, page: string): Promise<ConvMeta> {
  const now = Date.now()
  const m: ConvMeta = {
    id: rid(), owner, title: 'Новый диалог', status: 'new', createdAt: now, updatedAt: now,
    firstPage: page, lastPage: page, products: [], msgCount: 0, handoff: false,
  }
  await saveMeta(m)
  return m
}

/** Диалог возвращается, только если принадлежит этому владельцу — чужие id не читаются. */
export async function getConversation(cid: string, owner: string): Promise<ConvMeta | null> {
  if (!CID_RE.test(cid)) return null
  const [raw] = await kvPipeline([['GET', kMeta(cid)]])
  const m = parse<ConvMeta>(raw)
  return m && m.owner === owner ? m : null
}

export async function getConversationAdmin(cid: string): Promise<ConvMeta | null> {
  if (!CID_RE.test(cid)) return null
  const [raw] = await kvPipeline([['GET', kMeta(cid)]])
  return parse<ConvMeta>(raw)
}

export async function updateConversation(m: ConvMeta, patch: Partial<ConvMeta>): Promise<ConvMeta> {
  const next = { ...m, ...patch, updatedAt: Date.now() }
  await saveMeta(next)
  return next
}

export async function addMessage(cid: string, role: StoredMsg['role'], text: string): Promise<StoredMsg> {
  const ts = Date.now()
  const msg: StoredMsg = { id: ts, role, text: text.slice(0, 4000), ts }
  await kvPipeline([
    ['RPUSH', kMsgs(cid), JSON.stringify(msg)],
    ['LTRIM', kMsgs(cid), -MSG_MAX, -1],
  ])
  return msg
}

export async function getMessages(cid: string, last = MSG_MAX): Promise<StoredMsg[]> {
  const [arr] = await kvPipeline([['LRANGE', kMsgs(cid), -last, -1]])
  return (Array.isArray(arr) ? arr : []).map(r => parse<StoredMsg>(r)).filter((x): x is StoredMsg => !!x)
}

/** Последние диалоги посетителя (по умолчанию 5), самый свежий первым. */
export async function listConversations(owner: string, limit = 5): Promise<ConvMeta[]> {
  const [ids] = await kvPipeline([['ZREVRANGE', kOwner(owner), 0, limit - 1]])
  const list: string[] = Array.isArray(ids) ? ids : []
  if (!list.length) return []
  const raws = await kvPipeline(list.map(id => ['GET', kMeta(id)]))
  return raws.map(r => parse<ConvMeta>(r)).filter((x): x is ConvMeta => !!x)
}

/** Склейка: при авторизации/привязке телефона переносим диалоги анонимного vid на основной аккаунт. */
export async function mergeOwner(fromOwner: string, toOwner: string): Promise<number> {
  if (fromOwner === toOwner) return 0
  const [ids] = await kvPipeline([['ZRANGE', kOwner(fromOwner), 0, -1]])
  const list: string[] = Array.isArray(ids) ? ids : []
  for (const id of list) {
    const [raw] = await kvPipeline([['GET', kMeta(id)]])
    const m = parse<ConvMeta>(raw)
    if (m && m.owner === fromOwner) await saveMeta({ ...m, owner: toOwner })
  }
  if (list.length) await kvPipeline([['DEL', kOwner(fromOwner)]])
  return list.length
}

export async function listAllConversations(limit = 200): Promise<ConvMeta[]> {
  const [ids] = await kvPipeline([['ZREVRANGE', K_IDX, 0, limit - 1]])
  const list: string[] = Array.isArray(ids) ? ids : []
  if (!list.length) return []
  const raws = await kvPipeline(list.map(id => ['GET', kMeta(id)]))
  return raws.map(r => parse<ConvMeta>(r)).filter((x): x is ConvMeta => !!x)
}
