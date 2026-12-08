// Быстрый ответ клиенту из Telegram: чистые функции (без сети), чтобы их можно было тестировать.
// Используется scripts/tg-poller.js. Кнопки под карточкой заказа создаёт quickReplyKeyboard()
// в src/lib/telegram.ts — callback_data у них вида qr:<действие>:<id заказа>.
'use strict'

// Метка в черновике, которую менеджер заполняет ответом на сообщение с черновиком
const PLACEHOLDER = '{ТЕКСТ}'

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Телефон → цифры в международном формате без «+» (для wa.me и t.me/+). '' если не похож на номер.
function normPhone(raw) {
  const d = String(raw ?? '').replace(/\D/g, '')
  if (d.length === 11 && (d[0] === '8' || d[0] === '7')) return '7' + d.slice(1)
  if (d.length === 10) return '7' + d
  if (d.length >= 11 && d.length <= 15) return d
  return ''
}

function money(n) {
  return `${Number(n || 0).toLocaleString('ru-RU').replace(/ /g, ' ')} ₽`
}

function shortId(leadId) {
  return String(leadId || '').split('-')[1] || String(leadId || '')
}

function leadPhone(lead) {
  return lead?.form?.phone || lead?.phone || ''
}

function leadName(lead) {
  return String(lead?.form?.name || '').trim()
}

function deliveryLine(form) {
  if (!form) return ''
  if (form.deliveryMethod === 'pvz') return `Доставка: ПВЗ ${form.pvzAddress || ''}`.trim()
  if (form.deliveryMethod === 'pickup') return 'Доставка: самовывоз'
  if (form.deliveryMethod === 'courier') return `Доставка: курьер ${form.address || ''}`.trim()
  return ''
}

// Список позиций для клиента; у заявки на звонок вместо состава — текст note (товар)
function itemsBlock(lead, withPrices) {
  if (Array.isArray(lead?.items) && lead.items.length) {
    return lead.items
      .map(i => `— ${i.title} × ${i.qty}${withPrices ? ` = ${money(i.price * i.qty)}` : ''}`)
      .join('\n')
  }
  return lead?.note ? `— ${lead.note}` : ''
}

function buildDraft(action, lead, opts = {}) {
  const sig = opts.signature || '— PLATFORMA, platforma-msk.ru'
  const name = leadName(lead)
  const greet = name ? `Здравствуйте, ${name}!` : 'Здравствуйте!'
  const hasOrder = Array.isArray(lead?.items) && lead.items.length > 0
  const intro = hasOrder ? 'Это PLATFORMA, вы оформили заказ на нашем сайте.' : 'Это PLATFORMA, вы оставляли заявку на нашем сайте.'
  const list = itemsBlock(lead, false)
  const listBlock = list ? `\n${list}\n` : ''

  switch (action) {
    case 'oos':
      return `${greet}\n${intro} К сожалению, сейчас нет в наличии:${listBlock || ' нужной вам позиции.\n'}\nПодскажите, пожалуйста: подобрать вам замену или отменить позицию?\n${sig}`
    case 'alt':
      return `${greet}\n${intro} По позиции${listBlock || ' из вашей заявки '}есть аналог: ${PLACEHOLDER}\nПодойдёт ли вам такой вариант?\n${sig}`
    case 'ok': {
      const full = itemsBlock(lead, true)
      const parts = [`${greet}\n${intro} Ваш заказ принят в работу.`]
      if (full) parts.push(`\n${full}`)
      if (hasOrder && lead.total) parts.push(`Сумма: ${money(lead.total)}`)
      const dl = deliveryLine(lead.form)
      if (dl) parts.push(dl)
      parts.push('Если что-то изменится — сразу напишем.')
      parts.push(sig)
      return parts.join('\n')
    }
    case 'eta':
      return `${greet}\n${intro} Уточнили сроки по вашему заказу.${listBlock}\nСрок поставки: ${PLACEHOLDER}\n${sig}`
    case 'partner':
      return `${greet}\n${intro}\n${opts.partnerText || PLACEHOLDER}\n${sig}`
    case 'own':
    default:
      return `${greet}\n${PLACEHOLDER}\n${sig}`
  }
}

function waUrl(phone, text) {
  const d = normPhone(phone)
  if (!d) return null
  const base = `https://wa.me/${d}`
  const withText = `${base}?text=${encodeURIComponent(text)}`
  // у кнопок Telegram лимит на длину URL — для длинного черновика открываем чат без текста
  return withText.length <= 1800 ? withText : base
}

function tgPhoneUrl(phone) {
  const d = normPhone(phone)
  return d ? `https://t.me/+${d}` : null
}

function hasPlaceholder(text) {
  return String(text).includes(PLACEHOLDER)
}

// Что делает ответ менеджера на сообщение с черновиком:
//  «!текст» — заменить черновик целиком; иначе, если в черновике есть {ТЕКСТ}, подставить туда;
//  иначе заменить черновик целиком.
function applyReply(draftText, reply) {
  const r = String(reply || '').trim()
  if (r.startsWith('!')) return r.slice(1).trim()
  if (hasPlaceholder(draftText)) return draftText.replace(PLACEHOLDER, r)
  return r
}

// Сообщение-черновик (HTML): шапка с контактами, сам текст в <pre> (нажатие копирует), подсказка
function draftMessage(lead, text) {
  const phone = leadPhone(lead)
  const email = lead?.form?.email
  const head =
    `✉️ <b>Черновик</b> — ${esc(leadName(lead) || 'клиент')}, №${esc(shortId(lead?.id))}\n` +
    (phone ? `📱 ${esc(phone)}\n` : '') +
    (email ? `📧 ${esc(email)}\n` : '')
  const hint = hasPlaceholder(text)
    ? `\n✍️ Ответь на это сообщение — твой текст встанет на место ${PLACEHOLDER}. «!текст» заменит весь черновик.`
    : `\n💡 Ответь на это сообщение — текст заменит черновик. Нажми на текст, чтобы скопировать (например, для почты).`
  return `${head}\n<pre>${esc(String(text).slice(0, 3000))}</pre>${hint}`
}

function draftKeyboard(lead, text) {
  const rows = []
  if (!hasPlaceholder(text)) {
    const phone = leadPhone(lead)
    const wa = waUrl(phone, text)
    const tg = tgPhoneUrl(phone)
    const row = []
    if (wa) row.push({ text: '💬 WhatsApp', url: wa })
    if (tg) row.push({ text: '✈️ Telegram', url: tg })
    if (row.length) rows.push(row)
  }
  if (hasPlaceholder(text) === false && String(text).length <= 256) rows.push([{ text: '📋 Копировать текст', copy_text: { text: String(text) } }])
  rows.push([{ text: '🗑 Убрать черновик', callback_data: 'qd:del' }])
  return { inline_keyboard: rows }
}

// Текст для партнёра: только состав и тип доставки, без контактов клиента (как и раньше)
function partnerText(lead) {
  const lines = (Array.isArray(lead?.items) ? lead.items : [])
    .map(i => `— ${i.title} × ${i.qty} = ${money(i.price * i.qty)}`)
    .join('\n')
  const f = lead?.form || {}
  const dm = f.deliveryMethod === 'pvz' ? 'Пункт выдачи (ПВЗ)' : f.deliveryMethod === 'pickup' ? 'Самовывоз' : f.deliveryMethod === 'courier' ? 'Курьер' : ''
  return (
    `📋 Заявка — PLATFORMA, заказ №${shortId(lead?.id)}\n\n` +
    (lines ? `📦 Состав:\n${lines}\n\n` : '') +
    (lead?.total ? `💰 Сумма заказа: ${money(lead.total)}\n` : '') +
    (dm ? `🚚 Тип доставки: ${dm}\n` : '') +
    `\nЕсть ли в наличии, какой срок? Ответьте реплаем на это сообщение.`
  )
}

module.exports = {
  PLACEHOLDER, esc, normPhone, money, shortId, leadPhone, leadName,
  buildDraft, waUrl, tgPhoneUrl, hasPlaceholder, applyReply,
  draftMessage, draftKeyboard, partnerText,
}
