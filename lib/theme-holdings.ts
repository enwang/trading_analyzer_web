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
  /** % change vs the close 5 trading days back (same definition as the theme list). */
  w1: number | null
  /** % change vs the close 21 trading days back; null with <21 completed closes. */
  m1: number | null
  /** % change vs the last completed close of the previous calendar year. */
  ytd: number | null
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
 * Plain display ticker for a holding: foreign listings arrive with an
 * exchange prefix ("TSX:HIVE") or a Canadian suffix ("DGX.V", "SHOP.TO");
 * Wilson wants the plain US-style symbol everywhere (display, links).
 */
function normalizeTicker(raw: string): string {
  let t = raw.toUpperCase()
  if (t.includes(':')) t = t.slice(t.indexOf(':') + 1)
  if (t.endsWith('.V')) t = t.slice(0, -2)
  else if (t.endsWith('.TO')) t = t.slice(0, -3)
  return t
}

interface ParsedHolding {
  /** Symbol exactly as stockanalysis.com printed it (kept for pricing). */
  rawTicker: string
  /** Normalized display ticker (see normalizeTicker). */
  ticker: string
  name: string
  weight: number
}

/**
 * Find the holdings table (the one whose headers mention Symbol, Name and
 * Weight) and return its rows sorted by weight descending, deduped by
 * normalized ticker. Returns null when the page has no parseable holdings
 * table.
 */
export function parseHoldingsTable(html: string): ParsedHolding[] | null {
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
    const byTicker = new Map<string, ParsedHolding>()
    for (const row of table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(
        (m) => cellText(m[1])
      )
      if (cells.length <= lastIdx) continue
      const rawTicker = cells[symbolIdx].toUpperCase()
      const name = cells[nameIdx]
      const weight = Number.parseFloat(cells[weightIdx].replace('%', ''))
      if (!rawTicker || !name || !Number.isFinite(weight)) continue
      if (isAggregateRow(rawTicker, name)) continue
      const ticker = normalizeTicker(rawTicker)
      if (!ticker) continue
      const existing = byTicker.get(ticker)
      if (!existing || weight > existing.weight) {
        byTicker.set(ticker, { rawTicker, ticker, name, weight })
      }
    }
    if (byTicker.size > 0) {
      return [...byTicker.values()]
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
      if (holdings) return enrichWithPeriods(holdings)
    } catch {
      // Timed out or network error — try the fallback URL.
    }
  }
  return null
}

// --- Period % changes per holding, from Yahoo daily bars ----------------
// Same definitions as lib/theme-tracker's theme quotes: "today" is the
// live price vs the last completed daily close (bars dated before today in
// New York), "w1" vs the close 5 trading days back, "m1" vs the close 21
// trading days back, "ytd" vs the last completed close of the prior year.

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
 * Candidate Yahoo symbols for pricing a holding, best first.
 * - IBIT's holding is listed as BTC; Yahoo prices it as BTC-USD.
 * - An exchange-prefixed listing (TSX:HIVE) names the same company by its
 *   plain symbol — price that (HIVE), with the post-colon form as backup.
 * - A Canadian-suffixed listing (DGX.V, SHOP.TO) is priced ONLY under its
 *   Yahoo foreign form. The stripped symbol is often a different US
 *   company (DGX.V stripped is DGX = Quest Diagnostics, not Digi Power X),
 *   so falling back to it would silently show the wrong stock's move.
 * - Class shares use dashes on Yahoo (BRK.B -> BRK-B).
 */
function pricingCandidates(rawTicker: string): string[] {
  if (rawTicker === 'BTC') return ['BTC-USD']
  const candidates: string[] = []
  const push = (s: string) => {
    if (s && !candidates.includes(s)) candidates.push(s)
  }
  if (rawTicker.includes(':')) {
    push(normalizeTicker(rawTicker))
    push(rawTicker.slice(rawTicker.indexOf(':') + 1))
  } else if (rawTicker.endsWith('.V') || rawTicker.endsWith('.TO')) {
    push(rawTicker)
  } else {
    push(rawTicker)
    if (rawTicker.includes('.')) push(rawTicker.replace(/\./g, '-'))
  }
  return candidates
}

export interface PeriodPcts {
  today: number | null
  w1: number | null
  m1: number | null
  ytd: number | null
}

const NO_PERIODS: PeriodPcts = { today: null, w1: null, m1: null, ytd: null }

interface QuoteOutcome {
  periods: PeriodPcts
  /** True when Yahoo says the symbol does not exist (404 / error payload). */
  notFound: boolean
}

function pctChange(price: number, base: number): number {
  return Math.round((price / base - 1) * 10000) / 100
}

async function fetchPeriodsForSymbol(
  symbol: string,
  crypto: boolean
): Promise<QuoteOutcome> {
  let response: Response
  try {
    // 2y of daily bars: enough completed closes for the 21-day 1M base
    // and the prior year-end close the YTD base needs.
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?range=2y&interval=1d`
    // No custom User-Agent: Yahoo's chart API accepts the default fetch
    // client, while a browser UA from datacenter IPs gets rejected.
    response = await fetch(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  } catch {
    return { periods: NO_PERIODS, notFound: false }
  }
  if (response.status === 404) return { periods: NO_PERIODS, notFound: true }
  if (!response.ok) return { periods: NO_PERIODS, notFound: false }

  let payload: YahooChartResponse
  try {
    payload = (await response.json()) as YahooChartResponse
  } catch {
    return { periods: NO_PERIODS, notFound: false }
  }
  const result = payload.chart?.result?.[0]
  if (!result) return { periods: NO_PERIODS, notFound: true }
  const price = result.meta?.regularMarketPrice
  if (typeof price !== 'number' || !Number.isFinite(price)) {
    return { periods: NO_PERIODS, notFound: false }
  }

  const timestamps = result.timestamp ?? []
  const closes = result.indicators?.quote?.[0]?.close ?? []
  // Equity bars are timestamped in New York time; crypto bars are
  // UTC-midnight stamped, so bucket those by UTC date instead.
  const fmt = crypto ? UTC_DATE : NY_DATE
  const today = fmt.format(new Date())

  // Completed bars: dated before today, with a real close, chronological.
  const completed: number[] = []
  const completedDates: string[] = []
  for (let i = 0; i < timestamps.length; i++) {
    const close = closes[i]
    if (close == null || !Number.isFinite(close)) continue
    const date = fmt.format(new Date(timestamps[i] * 1000))
    if (date < today) {
      completed.push(close)
      completedDates.push(date)
    }
  }
  // The symbol exists (it has a live price) but has no completed prior
  // close yet — keep the row and let the UI show dashes.
  if (completed.length === 0) {
    return { periods: NO_PERIODS, notFound: false }
  }

  const lastClose = completed[completed.length - 1]
  const weekBase =
    completed.length >= 5 ? completed[completed.length - 5] : completed[0]
  const monthBase =
    completed.length >= 21 ? completed[completed.length - 21] : null
  const yearStart = `${today.slice(0, 4)}-01-01`
  let yearEndBase: number | null = null
  for (let i = 0; i < completed.length; i++) {
    if (completedDates[i] < yearStart) yearEndBase = completed[i]
    else break
  }

  return {
    periods: {
      today: pctChange(price, lastClose),
      w1: pctChange(price, weekBase),
      m1: monthBase != null ? pctChange(price, monthBase) : null,
      ytd: yearEndBase != null ? pctChange(price, yearEndBase) : null,
    },
    notFound: false,
  }
}

interface PeriodsResult {
  periods: PeriodPcts
  /** True when every candidate symbol was a Yahoo 404 — no such listing. */
  missing: boolean
}

async function fetchPeriods(rawTicker: string): Promise<PeriodsResult> {
  let sawCandidate = false
  let allNotFound = true
  for (const symbol of pricingCandidates(rawTicker)) {
    sawCandidate = true
    const outcome = await fetchPeriodsForSymbol(
      symbol,
      symbol === 'BTC-USD'
    )
    if (outcome.periods.today != null) {
      return { periods: outcome.periods, missing: false }
    }
    if (!outcome.notFound) allNotFound = false
  }
  return { periods: NO_PERIODS, missing: sawCandidate && allNotFound }
}

async function enrichWithPeriods(
  parsed: ParsedHolding[]
): Promise<EtfHolding[]> {
  // Batched like fetchThemeQuotes: dozens of simultaneous chart requests
  // can trip Yahoo's rate limiting from shared datacenter egress IPs.
  const BATCH_SIZE = 6
  const enriched: EtfHolding[] = []
  for (let i = 0; i < parsed.length; i += BATCH_SIZE) {
    const batch = parsed.slice(i, i + BATCH_SIZE)
    const results = await Promise.all(
      batch.map((h) => fetchPeriods(h.rawTicker))
    )
    batch.forEach((h, j) => {
      // A holding Yahoo cannot price under any candidate (e.g. WGMI's
      // DGX.V, a TSX Venture listing with no Yahoo quote) is omitted
      // entirely rather than shown as a permanent dash row. Transient
      // failures keep the row with null period values.
      if (results[j].missing) return
      enriched.push({
        ticker: h.ticker,
        name: h.name,
        weight: h.weight,
        ...results[j].periods,
      })
    })
  }
  return enriched
}
