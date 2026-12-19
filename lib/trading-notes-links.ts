const TRADE_PATH_RE = /\/trades\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?(?:[?#].*)?$/i
const BARE_URL_RE = /https?:\/\/[^\s<>"']+/gi

export function parseTradeIdFromUrl(value: string): string | null {
  const trimmed = value.trim()
  try {
    const url = new URL(trimmed, 'https://trading-analyzer.local')
    return url.pathname.match(TRADE_PATH_RE)?.[1] ?? null
  } catch {
    return trimmed.match(TRADE_PATH_RE)?.[1] ?? null
  }
}

export function isTradeUrl(value: string): boolean {
  return parseTradeIdFromUrl(value) != null
}

export function shortUrlLabel(value: string): string {
  if (isTradeUrl(value)) return 'Trade ↗'
  try {
    const url = new URL(value)
    const host = url.hostname.replace(/^www\./, '')
    const path = url.pathname === '/' ? '' : url.pathname
    const label = `${host}${path}`
    return label.length > 42 ? `${label.slice(0, 41)}…` : label
  } catch {
    return value.length > 42 ? `${value.slice(0, 41)}…` : value
  }
}

export function hrefForUrl(value: string): string {
  const tradeId = parseTradeIdFromUrl(value)
  return tradeId ? `/trades/${tradeId}` : value
}

function escapeAttribute(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function trimUrlPunctuation(url: string): { url: string; trailing: string } {
  let trimmed = url
  let trailing = ''
  while (/[.,;:!?]$/.test(trimmed)) {
    trailing = trimmed.at(-1) + trailing
    trimmed = trimmed.slice(0, -1)
  }
  if (trimmed.endsWith(')') && !trimmed.includes('(')) {
    trailing = ')' + trailing
    trimmed = trimmed.slice(0, -1)
  }
  return { url: trimmed, trailing }
}

/**
 * Turn bare URLs in saved note HTML into short, clickable links. Existing
 * anchors and tag attributes are left untouched.
 */
export function linkifyBareUrlsInHtml(html: string): string {
  const parts = html.split(/(<[^>]+>)/g)
  let insideAnchor = false

  return parts.map((part) => {
    if (part.startsWith('<')) {
      if (/^<a\b/i.test(part)) insideAnchor = true
      if (/^<\/a\s*>/i.test(part)) insideAnchor = false
      return part
    }
    if (insideAnchor) return part

    return part.replace(BARE_URL_RE, (match) => {
      const { url, trailing } = trimUrlPunctuation(match)
      const href = hrefForUrl(url)
      const tradeId = parseTradeIdFromUrl(url)
      const tradeAttr = tradeId ? ` data-trade-link="${tradeId}"` : ''
      return `<a href="${escapeAttribute(href)}"${tradeAttr}>${shortUrlLabel(url)}</a>${trailing}`
    })
  }).join('')
}

export function splitTextByUrls(text: string): Array<{ text: string; href?: string }> {
  const segments: Array<{ text: string; href?: string }> = []
  let lastIndex = 0

  for (const match of text.matchAll(BARE_URL_RE)) {
    const raw = match[0]
    const start = match.index ?? 0
    const { url, trailing } = trimUrlPunctuation(raw)
    if (start > lastIndex) segments.push({ text: text.slice(lastIndex, start) })
    segments.push({ text: shortUrlLabel(url), href: hrefForUrl(url) })
    if (trailing) segments.push({ text: trailing })
    lastIndex = start + raw.length
  }

  if (lastIndex < text.length) segments.push({ text: text.slice(lastIndex) })
  return segments
}
