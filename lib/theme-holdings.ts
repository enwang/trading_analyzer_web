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
  /** Today's % change vs the prior close, or null when no price was found. */
  today: number | null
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
 * Aggregate rows (e.g. "Others", cash lines like "USD CASH") are not real
 * holdings — drop them so the panel only lists actual positions.
 */
function isAggregateRow(ticker: string, name: string): boolean {
  const t = ticker.toLowerCase()
  const n = name.toLowerCase()
  if (t === 'others' || n === 'others') return true
  // "OTHER ASSETS AND LIABILITIES", "USD CASH" and similar non-positions.
  if (n.startsWith('other') || n.includes('cash')) return true
  // No real symbol: blank, a dash, "N/A", or something with a space.
  if (!t || t === '-' || t === 'n/a' || t.includes(' ')) return true
  return false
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
      if (isAggregateRow(ticker, name)) continue
      holdings.push({ ticker, name, weight, today: null })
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
      if (holdings) return enrichWithToday(holdings)
    } catch {
      // Timed out or network error — try the fallback URL.
    }
  }
  return null
}

// --- Today's % change per holding, from Yahoo daily bars -----------------
// Same definition as lib/theme-tracker's "today": the live price vs the
// last completed daily close (bars dated before today in New York).

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: { regularMarketPrice?: number | null }
      timestamp?: number[]
      indicators?: {
        quote?: Array<{ close?: Array<number | null> }>
      }
    }>
  }
}

const NY_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const UTC_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/**
 * Candidate Yahoo symbols for a holding ticker, best first. IBIT's holding
 * is listed as BTC; Yahoo prices it as BTC-USD. Foreign listings come from
 * stockanalysis.com with an exchange prefix (TSX:HIVE) — the bare symbol
 * usually resolves. Class shares use dashes on Yahoo (BRK.B -> BRK-B),
 * while a ".V" suffix (TSX Venture) is already Yahoo's format.
 */
function yahooCandidates(ticker: string): string[] {
  if (ticker === 'BTC') return ['BTC-USD']
  const bare = ticker.includes(':')
    ? ticker.slice(ticker.indexOf(':') + 1)
    : ticker
  const candidates = [bare]
  if (bare.includes('.') && !bare.endsWith('.V')) {
    candidates.push(bare.replace(/\./g, '-'))
  }
  if (bare !== ticker) candidates.push(ticker)
  return candidates
}

async function fetchTodayPctForSymbol(
  symbol: string,
  crypto: boolean
): Promise<number | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?range=1mo&interval=1d`
    // No custom User-Agent: Yahoo's chart API accepts the default fetch
    // client, while a browser UA from datacenter IPs gets rejected.
    const response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!response.ok) return null

    const payload = (await response.json()) as YahooChartResponse
    const result = payload.chart?.result?.[0]
    const price = result?.meta?.regularMarketPrice
    if (typeof price !== 'number' || !Number.isFinite(price)) return null

    const timestamps = result?.timestamp ?? []
    const closes = result?.indicators?.quote?.[0]?.close ?? []
    // Equity bars are timestamped in New York time; crypto bars are
    // UTC-midnight stamped, so bucket those by UTC date instead.
    const fmt = crypto ? UTC_DATE : NY_DATE
    const today = fmt.format(new Date())

    let lastClose: number | null = null
    for (let i = 0; i < timestamps.length; i++) {
      const close = closes[i]
      if (close == null || !Number.isFinite(close)) continue
      if (fmt.format(new Date(timestamps[i] * 1000)) < today) {
        lastClose = close
      }
    }
    if (lastClose == null || lastClose === 0) return null
    return Math.round((price / lastClose - 1) * 10000) / 100
  } catch {
    return null
  }
}

async function fetchTodayPct(ticker: string): Promise<number | null> {
  for (const symbol of yahooCandidates(ticker)) {
    const pct = await fetchTodayPctForSymbol(symbol, symbol === 'BTC-USD')
    if (pct != null) return pct
  }
  return null
}

async function enrichWithToday(holdings: EtfHolding[]): Promise<EtfHolding[]> {
  // Batched like fetchThemeQuotes: dozens of simultaneous chart requests
  // can trip Yahoo's rate limiting from shared datacenter egress IPs.
  const BATCH_SIZE = 6
  const enriched = [...holdings]
  for (let i = 0; i < enriched.length; i += BATCH_SIZE) {
    const batch = enriched.slice(i, i + BATCH_SIZE)
    const pcts = await Promise.all(batch.map((h) => fetchTodayPct(h.ticker)))
    batch.forEach((h, j) => {
      h.today = pcts[j]
    })
  }
  return enriched
}
