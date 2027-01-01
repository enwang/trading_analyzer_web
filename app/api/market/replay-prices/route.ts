import { NextResponse } from 'next/server'
import { fetchSplits, unadjustClose } from '@/lib/market/yahoo-splits'

export interface ReplayPrice {
  close: number | null
  /** ET date of the bar the close came from (may precede the requested date). */
  closeDate: string | null
  /** Previous trading day's close, on the same as-traded basis as `close`. */
  prevClose: number | null
  prevCloseDate: string | null
  /**
   * Close vs previous close, in percent. Computed from Yahoo's
   * split-adjusted closes so a split ex-date shows the real move, not the
   * split factor.
   */
  dayChangePct: number | null
}

// In-memory cache: historical closes never change, so cache aggressively.
// Key: `${symbol}|${date}`.
const cache = new Map<string, { value: ReplayPrice; at: number }>()
const CACHE_TTL_MS = 60 * 60 * 1000

function etDateKey(tsSeconds: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(tsSeconds * 1000))
}

async function fetchCloseOnOrBefore(symbol: string, date: string): Promise<ReplayPrice> {
  const key = `${symbol}|${date}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value

  const end = Math.floor(new Date(date + 'T23:59:59Z').getTime() / 1000) + 86400
  const start = end - 86400 * 21 // enough lookback for weekends/holidays
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?period1=${start}&period2=${end}&interval=1d&includePrePost=false`
  const res = await fetch(url, {
    next: { revalidate: 3600 },
    headers: { 'User-Agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`Yahoo chart error for ${symbol}`)
  const json = await res.json()
  const result = json?.chart?.result?.[0]
  const timestamps: number[] = result?.timestamp ?? []
  const closes: Array<number | null> = result?.indicators?.quote?.[0]?.close ?? []

  let value: ReplayPrice = {
    close: null,
    closeDate: null,
    prevClose: null,
    prevCloseDate: null,
    dayChangePct: null,
  }
  // Valid bars on or before the requested date, newest first.
  const bars: Array<{ barDate: string; close: number }> = []
  for (let i = timestamps.length - 1; i >= 0 && bars.length < 2; i--) {
    const barDate = etDateKey(timestamps[i])
    const close = closes[i]
    if (barDate <= date && close != null && Number.isFinite(close)) {
      bars.push({ barDate, close })
    }
  }
  if (bars.length > 0) {
    // Yahoo closes are split-adjusted to today's basis; Replay shows the
    // price actually traded that day, so undo splits after the bar date.
    const splits = await fetchSplits(symbol).catch(() => [])
    const [last, prev] = bars
    value = {
      close: unadjustClose(last.close, last.barDate, splits),
      closeDate: last.barDate,
      prevClose: prev ? unadjustClose(prev.close, prev.barDate, splits) : null,
      prevCloseDate: prev?.barDate ?? null,
      dayChangePct:
        prev && prev.close !== 0 ? ((last.close - prev.close) / prev.close) * 100 : null,
    }
  }
  cache.set(key, { value, at: Date.now() })
  return value
}

/** GET /api/market/replay-prices?symbols=AAPL,MSFT&date=2026-12-23 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const symbolsParam = searchParams.get('symbols')
  const date = searchParams.get('date')
  if (!symbolsParam || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: 'symbols and date (YYYY-MM-DD) are required' }, { status: 400 })
  }
  const symbols = Array.from(
    new Set(symbolsParam.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))
  ).slice(0, 60)

  const entries = await Promise.all(
    symbols.map(async (symbol) => {
      try {
        return [symbol, await fetchCloseOnOrBefore(symbol, date)] as const
      } catch {
        return [
          symbol,
          {
            close: null,
            closeDate: null,
            prevClose: null,
            prevCloseDate: null,
            dayChangePct: null,
          } as ReplayPrice,
        ] as const
      }
    })
  )
  return NextResponse.json({ date, prices: Object.fromEntries(entries) })
}
