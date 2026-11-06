// Ограничение запросов на Redis (fixed window). Нет Redis — лимит не применяется, но ИИ тоже не работает.
import { kvPipeline } from '@/lib/kv'
import { AI_DAILY_CAP } from './config'

async function hit(key: string, ttlSec: number): Promise<number> {
  const r = await kvPipeline([['INCR', key], ['EXPIRE', key, ttlSec, 'NX']])
  return Number(r[0]) || 0
}

export type LimitResult = { ok: true } | { ok: false; reason: 'visitor' | 'ip' | 'daily_cap' }

export async function checkLimits(vid: string, ip: string): Promise<LimitResult> {
  const day = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10)
  const [v, i, d] = await Promise.all([
    hit(`ai:rl:v:${vid}`, 600),      // 20 сообщений за 10 минут на посетителя
    hit(`ai:rl:i:${ip}`, 600),       // 40 за 10 минут с одного IP
    hit(`ai:rl:d:${day}`, 90000),    // общий суточный потолок
  ])
  if (v > 20) return { ok: false, reason: 'visitor' }
  if (i > 40) return { ok: false, reason: 'ip' }
  if (d > AI_DAILY_CAP) return { ok: false, reason: 'daily_cap' }
  return { ok: true }
}
