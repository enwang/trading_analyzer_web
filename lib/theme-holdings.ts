// Holdings for a theme's representative ETF, read from stockanalysis.com's
// ETF pages. Their /etf/<ticker>/holdings/ page lists the top 25 holdings
// with weights; a few ETFs (e.g. IBIT, which holds a single asset) have no
// holdings subpage, so the main /etf/<ticker>/ page's holdings table is the
// fallback. Parsed with regexes — the tables are simple, flat HTML.

import { THEMES } from './theme-tracker'

export interface EtfHolding {
  ticker: string
  name: string
  /** Weight in percent, e.g. 9.1 means 9.1%. */
  weight: number
}

const MAX_HOLDINGS = 25
const FETCH_TIMEOUT_MS = 15_000

const VALID_ETFS = new Set(THEMES.map((t) => t.ticker))

export function isThemeEtf(ticker: string): boolean {
  return VALID_ETFS.has(ticker)
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function cellText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Find the holdings table (the one whose headers mention Symbol, Name and
 * Weight) and return its rows sorted by weight descending. Returns null
 * when the page has no parseable holdings table.
 */
export function parseHoldingsTable(html: string): EtfHolding[] | null {
  const tables = html.match(/<table[\s\S]*?<\/table>/gi) ?? []
  for (const table of tables) {
    const headers = [...table.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map(
      (m) => cellText(m[1]).toLowerCase()
    )
    const symbolIdx = headers.findIndex((h) => h.includes('symbol'))
    const nameIdx = headers.findIndex((h) => h.includes('name'))
    const weightIdx = headers.findIndex((h) => h.includes('weight'))
    if (symbolIdx < 0 || nameIdx < 0 || weightIdx < 0) continue

    const lastIdx = Math.max(symbolIdx, nameIdx, weightIdx)
    const holdings: EtfHolding[] = []
    for (const row of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(
        (m) => cellText(m[1])
      )
      if (cells.length <= lastIdx) continue
      const ticker = cells[symbolIdx].toUpperCase()
      const name = cells[nameIdx]
      const weight = Number.parseFloat(cells[weightIdx].replace('%', ''))
      if (!ticker || !name || !Number.isFinite(weight)) continue
      holdings.push({ ticker, name, weight })
    }
    if (holdings.length > 0) {
      return holdings
        .sort((a, b) => b.weight - a.weight)
        .slice(0, MAX_HOLDINGS)
    }
  }
  return null
}

export async function fetchEtfHoldings(
  ticker: string
): Promise<EtfHolding[] | null> {
  const lower = ticker.toLowerCase()
  const urls = [
    `https://stockanalysis.com/etf/${lower}/holdings/`,
    `https://stockanalysis.com/etf/${lower}/`,
  ]
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      })
      if (!response.ok) continue
      const holdings = parseHoldingsTable(await response.text())
      if (holdings) return holdings
    } catch {
      // Timed out or network error — try the fallback URL.
    }
  }
  return null
}
