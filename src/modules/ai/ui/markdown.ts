// Безопасный Markdown для ответов модели: HTML из текста экранируется, ссылки только http(s) и внутренние.
import { Marked } from 'marked'

const esc = (s: string) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html(token: { text: string }) { return esc(token.text) },
    image(token: { text: string }) { return esc(token.text) },
    link(this: any, token: { href: string; title?: string | null; tokens: any[] }) {
      const text: string = this.parser.parseInline(token.tokens)
      const href = String(token.href ?? '')
      if (!/^(https?:\/\/|\/(?!\/))/i.test(href)) return text
      const external = /^https?:/i.test(href)
      return `<a href="${esc(href)}"${token.title ? ` title="${esc(token.title)}"` : ''}` +
        `${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${text}</a>`
    },
  },
})

export function renderMarkdown(text: string): string {
  try { return md.parse(text, { async: false }) as string } catch { return esc(text) }
}
