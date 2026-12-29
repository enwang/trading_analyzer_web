import { NextResponse } from 'next/server'
import { fetchSplits, unadjustClose } from '@/lib/market/yahoo-splits'

/**
 * POST /api/market/leg-closes  { legs: [{ symbol, date }] }
 * → { closes: { "SYMBOL|YYYY-MM-DD": unadjustedClose | null } }
 *
 * Leg-day closes on the as-traded basis, used by Account Replay to judge
 * whether each stored execution leg is on its as-traded split basis or
 * restated to today's (see lib/replay.ts). One Yahoo chart fetch per
 * symbol covering all its requested dates; each date resolves to the
 * latest bar on or before it (weekends/holidays).
 */

// symbol -> sorted bars; historical closes never change, cache for a day.
const seriesCache = new Map<string, { bars: Array<{ date: string; close: number }>; at: number }>()
const CACHE_TTL_MS = 24 * 60 * 60 * 1000

function etDateKey(tsSeconds: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(tsSeconds * 1000))
}

async function fetchSeries(
  symbol: string,
  fromDate: string,
  toDate: string
): Promise<Array<{ date: string; close: number }>> {
  const key = `${symbol}|${fromDate}|${toDate}`
  const hit = seriesCache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.bars

  // Pad both ends: lookback for non-trading leg dates, headroom for TZ edges.
  const start = Math.floor(new Date(fromDate + 'T00:00:00Z').getTime() / 1000) - 86400 * 21
  const end = Math.floor(new Date(toDate + 'T23:59:59Z').getTime() / 1000) + 86400
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?period1=${start}&period2=${end}&interval=1d&includePrePost=false`
  const res = await fetch(url, {
    next: { revalidate: 86400 },
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`Yahoo chart error for ${symbol}`)
  const json = await res.json()
  const result = json?.chart?.result?.[0]
  const timestamps: number[] = result?.timestamp ?? []
  const closes: Array<number | null> = result?.indicators?.quote?.[0]?.close ?? []
  const splits = await fetchSplits(symbol).catch(() => [])

  const bars: Array<{ date: string; close: number }> = []
  for (let i = 0; i < timestamps.length; i++) {
    const close = closes[i]
    if (close == null || !Number.isFinite(close)) continue
    const barDate = etDateKey(timestamps[i])
    // Yahoo closes are split-adjusted to today; judging leg basis needs the
    // price actually traded that day.
    bars.push({ date: barDate, close: unadjustClose(close, barDate, splits) })
  }
  seriesCache.set(key, { bars, at: Date.now() })
  return bars
}

export async function POST(request: Request) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'JSON body required' }, { status: 400 })
  }
  const rawLegs = (body as { legs?: unknown })?.legs
  if (!Array.isArray(rawLegs)) {
    return NextResponse.json({ error: 'legs array is required' }, { status: 400 })
  }
  const bySymbol = new Map<string, Set<string>>()
  for (const item of rawLegs.slice(0, 5000)) {
    const symbol = String((item as { symbol?: unknown })?.symbol ?? '').trim().toUpperCase()
    const date = String((item as { date?: unknown })?.date ?? '')
    if (!symbol || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if (!bySymbol.has(symbol)) bySymbol.set(symbol, new Set())
    bySymbol.get(symbol)!.add(date)
  }

  const closes: Record<string, number | null> = {}
  await Promise.all(
    Array.from(bySymbol.entries())
      .slice(0, 300)
      .map(async ([symbol, dates]) => {
        const sorted = Array.from(dates).sort()
        let bars: Array<{ date: string; close: number }> = []
        try {
          bars = await fetchSeries(symbol, sorted[0], sorted[sorted.length - 1])
        } catch {
          bars = []
        }
        for (const date of sorted) {
          let value: number | null = null
          for (let i = bars.length - 1; i >= 0; i--) {
            if (bars[i].date <= date) {
              value = bars[i].close
              break
            }
          }
          closes[`${symbol}|${date}`] = value
        }
      })
  )
  return NextResponse.json({ closes })
}
