// Подготовка контекста для модели: товар на странице + найденные в каталоге товары + факты о магазине.
// Это «RAG» без векторов: используем уже существующий нечёткий поиск по каталогу (с опечатками и синонимами),
// поэтому работает с ЛЮБОЙ моделью, в том числе бесплатной без поддержки tool calling.
import { getCatalog, findCategory } from '@/lib/catalog'
import { findProductBySlug } from '@/lib/slug'
import { salePrice, fmt } from '@/lib/price'
import { searchProducts } from '@/lib/search'
import { HOME_FAQS } from '@/lib/faq'
import { DELIVERY_TAGLINE } from '@/lib/constants'
import { SITE_URL } from '@/lib/site'
import type { Product } from '@/types/catalog'

const PRODUCT_PATH = /^\/catalog\/([^/]+)\/([^/?#]+)/

function describeProduct(p: Product, href?: string): string {
  const prices = p.variants.map(v => salePrice(v.price))
  const min = prices.length ? Math.min(...prices) : 0
  const max = prices.length ? Math.max(...prices) : 0
  const feats = Object.entries(p.features ?? {}).slice(0, 14).map(([k, v]) => `${k}: ${v}`).join('; ')
  const variants = p.variants.slice(0, 6)
    .map(v => [v.sku_name || v.color, v.pack_quantity ? `в упаковке ${v.pack_quantity}` : '', `${fmt(salePrice(v.price))} ₽`]
      .filter(Boolean).join(', ')).join(' | ')
  return [
    `Название: ${p.title}`,
    href ? `Ссылка: ${SITE_URL}${href}` : '',
    `Цена: ${min === max ? `${fmt(min)} ₽` : `от ${fmt(min)} до ${fmt(max)} ₽`}`,
    variants ? `Варианты: ${variants}` : '',
    feats ? `Характеристики: ${feats}` : '',
    p.description ? `Описание: ${p.description.replace(/\s+/g, ' ').slice(0, 600)}` : '',
  ].filter(Boolean).join('\n')
}

/** Товар, на странице которого находится покупатель (если это карточка товара). */
export function currentProduct(page: string): { product: Product; href: string; title: string } | null {
  const m = PRODUCT_PATH.exec(page)
  if (!m) return null
  try {
    const cat = getCatalog()
    const c = findCategory(cat, m[1])
    const p = c && findProductBySlug(c.products, m[2])
    return p ? { product: p, href: `/catalog/${m[1]}/${m[2]}`, title: p.title } : null
  } catch { return null }
}

export function buildContext(page: string, userText: string): string {
  const parts: string[] = []

  const cur = currentProduct(page)
  if (cur) parts.push(`ТОВАР, КОТОРЫЙ СЕЙЧАС СМОТРИТ ПОКУПАТЕЛЬ:\n${describeProduct(cur.product, cur.href)}`)
  else if (page.startsWith('/catalog/')) parts.push(`Покупатель сейчас в разделе каталога: ${page}`)

  try {
    const { results } = searchProducts(userText, 5)
    if (results.length) {
      parts.push('ТОВАРЫ ИЗ КАТАЛОГА, НАЙДЕННЫЕ ПО ЗАПРОСУ (цены актуальные):\n' + results.map((r, i) =>
        `${i + 1}. ${r.title} — ${fmt(r.salePrice)} ₽ — ${SITE_URL}${r.href}` +
        (r.description ? `\n   ${r.description.replace(/\s+/g, ' ').slice(0, 200)}` : '')).join('\n'))
    }
  } catch { /* каталог недоступен — отвечаем без него */ }

  parts.push('ФАКТЫ О МАГАЗИНЕ:\n' + `Доставка: ${DELIVERY_TAGLINE}\n` +
    HOME_FAQS.slice(0, 8).map(f => `В: ${f.q}\nО: ${f.a}`).join('\n'))

  return parts.join('\n\n')
}
