import { NextResponse } from 'next/server'
import { isKvConfigured } from '@/lib/kv'
import { aiEnabled, getProviders } from '@/modules/ai/config'

// Виджет спрашивает, включён ли ИИ. Выключен — показывается обычный чат с менеджером.
export async function GET() {
  const enabled = aiEnabled() && getProviders().length > 0 && isKvConfigured()
  return NextResponse.json({ enabled }, { headers: { 'Cache-Control': 'public, max-age=60' } })
}
