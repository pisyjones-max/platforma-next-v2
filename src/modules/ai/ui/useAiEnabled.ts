'use client'
import { useEffect, useState } from 'react'

let cached: Promise<boolean> | null = null
function fetchEnabled(): Promise<boolean> {
  if (!cached) {
    cached = fetch('/api/ai/status').then(r => r.json()).then(d => !!d?.enabled).catch(() => false)
  }
  return cached
}

/** true — ИИ-консультант включён на сервере (AI_ENABLED=1 и есть провайдер). */
export function useAiEnabled(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => { let alive = true; fetchEnabled().then(v => { if (alive) setOn(v) }); return () => { alive = false } }, [])
  return on
}
