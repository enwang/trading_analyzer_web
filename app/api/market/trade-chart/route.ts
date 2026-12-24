import { NextResponse } from 'next/server'
import {
  dailyRebuildCandidateDateKeys,
  dateKeyInMarketTimeZone,
  deduplicateDailyCandles,
  nextUtcDayStartSec,
  repairCorruptVolume,
  synthesizeDailyCandle,
} from '@/lib/market/chart-utils'

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      timestamp?: number[]
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>
          high?: Array<number | null>
          low?: Array<number | null>
          close?: Array<number | null>
          volume?: Array<number | null>
        }>
      }
    }>
  }
}

interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

// Yahoo Finance intraday data age limits
const AGE_1M  =  7 * 86_400_000
const AGE_5M  = 60 * 86_400_000
const AGE_15M = 60 * 86_400_000
const AGE_30M = 60 * 86_400_000
const AGE_1H  = 730 * 86_400_000

// A closed old trade's 5m data never changes, so cache Polygon-backed
// responses in memory (per warm instance) to stay well under the free
// tier's 5 calls/minute; the browser caches them too via Cache-Control.
const polygonResponseCache = new Map<string, { at: number; payload: unknown }>()
const POLYGON_CACHE_TTL_MS = 6 * 60 * 60_000

function requestedIntervalAgeLimitMs(timeframe: string): number | null {
  if (timeframe === '1m') return AGE_1M
  if (timeframe === '5m') return AGE_5M
  if (timeframe === '15m') return AGE_15M
  if (timeframe === '30m') return AGE_30M
  if (timeframe === '1h') return AGE_1H
  return null
}

function clampPeriod1ForRequestedInterval(period1: number, requiredStartMs: number, timeframe: string): number {
  const limitMs = requestedIntervalAgeLimitMs(timeframe)
  if (limitMs == null) return period1

  // Keep a safety margin inside Yahoo's age limit: Yahoo rejects the whole
  // intraday request when startTime sits on (or past) the boundary, and a
  // period1 clamped to exactly now-limit is already past it when evaluated.
  const hardEarliestMs = Date.now() - limitMs
  const earliestMs = hardEarliestMs + 86_400_000
  if (period1 * 1000 >= earliestMs) return period1

  // If the trade/range itself is too old, keep period1 unchanged so pickInterval
  // can choose the coarser Yahoo interval that still covers the trade. If only
  // the extra pre-entry context is too old, trim that context and preserve the
  // explicitly requested intraday timeframe.
  if (requiredStartMs < hardEarliestMs) return period1
  return Math.floor(earliestMs / 1000)
}

function pickInterval(spanMs: number, fromMs: number, timeframe: string, requiredStartMs?: number): string {
  const ageMs = Date.now() - fromMs
  const day = 86_400_000

  if (timeframe !== 'auto') {
    // Yahoo's data-age limit applies to the trade window itself, not to the
    // lookback start: clampPeriod1ForRequestedInterval may have trimmed
    // period1 to exactly the age boundary, so ageMs (measured from period1)
    // reads just over the limit for trades near the boundary and the
    // requested interval would be silently downgraded (the ~46–60 day dead
    // zone for 5m). Measure the requested interval's age from the trade.
    const requestedAgeMs = requiredStartMs != null ? Date.now() - requiredStartMs : ageMs
    if (timeframe === '1m'  && requestedAgeMs <= AGE_1M)  return '1m'
    if (timeframe === '5m'  && requestedAgeMs <= AGE_5M)  return '5m'
    if (timeframe === '15m' && requestedAgeMs <= AGE_15M) return '15m'
    if (timeframe === '30m' && requestedAgeMs <= AGE_30M) return '30m'
    if (timeframe === '1h') return '60m'
    if (timeframe === '1d') return '1d'
    // Fall through to auto when requested interval too old
  }

  if (spanMs <= 6 * 60 * 60_000) {
    if (ageMs <= AGE_1M)  return '1m'
    if (ageMs <= AGE_5M)  return '5m'
    if (ageMs <= AGE_1H)  return '60m'
    return '1d'
  }
  if (spanMs <= day) {
    if (ageMs <= AGE_5M)  return '5m'
    if (ageMs <= AGE_1H)  return '60m'
    return '1d'
  }
  if (spanMs <= 3 * day) {
    if (ageMs <= AGE_15M) return '15m'
    if (ageMs <= AGE_1H)  return '60m'
    return '1d'
  }
  if (spanMs <= 30 * day) {
    if (ageMs <= AGE_1H) return '60m'
    return '1d'
  }
  return '1d'
}

function preEntryLookbackMs(timeframe: string): number {
  const day = 86_400_000
  switch (timeframe) {
    case '1m': return 3 * day
    case '5m': return 14 * day
    case '15m': return 30 * day
    case '30m': return 45 * day
    case '1h': return 90 * day
    case '1d': return 365 * day
    default: return 30 * day
  }
}

async function fetchIntradayDailyCandle(symbol: string, dateKey: string): Promise<Candle | null> {
  const period1 = Math.floor(Date.parse(`${dateKey}T00:00:00Z`) / 1000)
  const period2 = period1 + 86400
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&period1=${period1}&period2=${period2}&includePrePost=false`

  try {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) return null

    const payload = (await response.json()) as YahooChartResponse
    const result = payload.chart?.result?.[0]
    const timestamps = result?.timestamp ?? []
    const quote = result?.indicators?.quote?.[0]
    const opens = quote?.open ?? []
    const highs = quote?.high ?? []
    const lows = quote?.low ?? []
    const closes = quote?.close ?? []
    const volumes = quote?.volume ?? []

    const intradayCandles = timestamps
      .map((tsSec, i) => {
        const open = opens[i]; const high = highs[i]
        const low = lows[i]; const close = closes[i]
        if ([open, high, low, close].some((v) => v == null || !Number.isFinite(v))) return null
        return { time: tsSec, open: open!, high: high!, low: low!, close: close!, volume: volumes[i] ?? null }
      })
      .filter((c): c is Candle => c != null)
      .filter((c) => dateKeyInMarketTimeZone(c.time * 1000) === dateKey)

    return synthesizeDailyCandle(intradayCandles)
  } catch {
    return null
  }
}

interface ParsedYahooCandles {
  candles: Candle[]
  /** Market date keys dropped because Yahoo returned a null OHLC field. */
  droppedDateKeys: string[]
}

function parseYahooCandles(payload: YahooChartResponse): ParsedYahooCandles {
  const result = payload.chart?.result?.[0]
  const timestamps = result?.timestamp ?? []
  const quote = result?.indicators?.quote?.[0]
  const opens = quote?.open ?? []
  const highs = quote?.high ?? []
  const lows = quote?.low ?? []
  const closes = quote?.close ?? []
  const volumes = quote?.volume ?? []

  const candles: Candle[] = []
  const droppedDateKeys: string[] = []
  timestamps.forEach((time, index) => {
    const open = opens[index]; const high = highs[index]
    const low = lows[index]; const close = closes[index]
    if ([open, high, low, close].some((value) => value == null || !Number.isFinite(value))) {
      droppedDateKeys.push(dateKeyInMarketTimeZone(time * 1000))
      return
    }
    candles.push({ time, open: open!, high: high!, low: low!, close: close!, volume: volumes[index] ?? null })
  })
  return { candles, droppedDateKeys }
}

/**
 * Yahoo's daily dataset lags after the close: the latest completed session
 * often arrives with close=null (dropped by the parser) or not at all.
 * Rebuild those dates — plus entry/exit/today — from 5m bars so the chart
 * never silently ends a session early.
 */
async function rebuildMissingDailyCandles(
  symbol: string,
  candles: Candle[],
  droppedDateKeys: string[],
  period2Sec: number,
  requiredDateKeys: Array<string | null | undefined> = [],
): Promise<Candle[]> {
  const nowMs = Date.now()
  const candidateDateKeys = dailyRebuildCandidateDateKeys({
    requiredDateKeys,
    latestDateKey: dateKeyInMarketTimeZone(nowMs),
    lastDateKey: candles.length > 0
      ? dateKeyInMarketTimeZone(candles[candles.length - 1].time * 1000)
      : null,
    droppedDateKeys,
    maxDateKey: dateKeyInMarketTimeZone(period2Sec * 1000),
    earliestDateKey: dateKeyInMarketTimeZone(nowMs - 55 * 86_400_000),
  })

  let result = candles
  for (const dateKey of candidateDateKeys) {
    const rebuilt = await fetchIntradayDailyCandle(symbol, dateKey)
    if (rebuilt) {
      result = deduplicateDailyCandles([...result, rebuilt])
    }
  }
  return result
}

async function fetchDailyContext(symbol: string, period1: number, period2: number): Promise<Candle[]> {
  const dailyLookbackSec = 400 * 86400
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&period1=${period1 - dailyLookbackSec}&period2=${period2}&includePrePost=false`

  try {
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) return []

    const payload = (await response.json()) as YahooChartResponse
    const { candles, droppedDateKeys } = parseYahooCandles(payload)
    return rebuildMissingDailyCandles(
      symbol,
      deduplicateDailyCandles(candles),
      droppedDateKeys,
      period2,
    )
  } catch {
    return []
  }
}

interface PolygonAggResponse {
  results?: Array<{ t: number; o: number; h: number; l: number; c: number; v?: number }>
}

const ET_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit',
})

function isRegularSessionBar(timeSec: number): boolean {
  let hour = 0
  let minute = 0
  for (const part of ET_TIME_FORMATTER.formatToParts(new Date(timeSec * 1000))) {
    if (part.type === 'hour') hour = Number(part.value) % 24
    if (part.type === 'minute') minute = Number(part.value)
  }
  const mins = hour * 60 + minute
  return mins >= 570 && mins < 960 // 09:30–16:00 ET
}

// Polygon (now Massive) keeps years of 5-minute bars, unlike Yahoo's ~60 days.
// Returns null on any failure so callers fall back to the Yahoo path.
async function fetchPolygonCandles(symbol: string, period1Sec: number, period2Sec: number): Promise<Candle[] | null> {
  const apiKey = process.env.POLYGON_API_KEY
  if (!apiKey) return null
  const ticker = encodeURIComponent(symbol.replace(/-/g, '.'))
  // Massive anchors its aggregate windows to the `from` timestamp: an
  // unaligned from (e.g. entry time minus lookback, landing at :08) shifts
  // every bar off the standard 5-minute grid (:33/:38 instead of :30/:35).
  // Floor `from` to the 5-minute grid so bars come back on-grid.
  const fromMs = Math.floor((period1Sec * 1000) / 300_000) * 300_000
  const toMs = period2Sec * 1000
  for (const host of ['api.massive.com', 'api.polygon.io']) {
    try {
      const url = `https://${host}/v2/aggs/ticker/${ticker}/range/5/minute/${fromMs}/${toMs}?adjusted=true&sort=asc&limit=50000&apiKey=${apiKey}`
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) continue
      const payload = (await response.json()) as PolygonAggResponse
      const results = payload.results ?? []
      if (results.length === 0) continue
      const candles = results
        .map((bar) => {
          const { o: open, h: high, l: low, c: close } = bar
          if ([open, high, low, close].some((v) => v == null || !Number.isFinite(v))) return null
          return { time: Math.floor(bar.t / 1000), open, high, low, close, volume: bar.v ?? null }
        })
        .filter((c): c is Candle => c != null)
        .filter((c) => isRegularSessionBar(c.time))
      if (candles.length > 0) return candles
    } catch {
      // try the next host
    }
  }
  return null
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const symbol    = searchParams.get('symbol')
  const entryTime = searchParams.get('entryTime')
  const exitTime  = searchParams.get('exitTime')
  const timeframe = searchParams.get('timeframe') ?? 'auto'

  // Charting Library datafeed passes explicit period1/period2 (Unix seconds)
  const p1Param = searchParams.get('period1')
  const p2Param = searchParams.get('period2')

  if (!symbol) {
    return NextResponse.json({ error: 'symbol is required' }, { status: 400 })
  }

  let period1: number
  let period2: number
  let entryMs: number
  let exitMs: number
  let spanMs: number
  let requiredStartMs: number
  let lookbackMs = preEntryLookbackMs(timeframe)

  if (p1Param && p2Param) {
    // Explicit range from the Charting Library datafeed
    period1 = Number(p1Param)
    period2 = Number(p2Param)
    entryMs = (Number(p1Param) + Number(p2Param)) / 2 * 1000 // midpoint (used only for interval picking)
    exitMs  = entryMs
    spanMs  = (Number(p2Param) - Number(p1Param)) * 1000
    requiredStartMs = period1 * 1000
    lookbackMs = Math.max(lookbackMs, Math.floor(spanMs * 0.5))
  } else {
    if (!entryTime) {
      return NextResponse.json({ error: 'entryTime or period1/period2 are required' }, { status: 400 })
    }
    entryMs = Date.parse(entryTime)
    if (Number.isNaN(entryMs)) {
      return NextResponse.json({ error: 'Invalid entryTime' }, { status: 400 })
    }
    const exitMsRaw = exitTime ? Date.parse(exitTime) : Number.NaN
    exitMs  = Number.isNaN(exitMsRaw) ? entryMs : exitMsRaw
    const hasExit   = exitTime && !Number.isNaN(exitMsRaw)
    const fromMs  = Math.min(entryMs, exitMs)
    const toMs    = Math.max(entryMs, exitMs)
    spanMs        = Math.max(toMs - fromMs, 30 * 60_000)
    requiredStartMs = fromMs
    const padding = Math.max(spanMs * 0.5, 4 * 60 * 60_000)
    // Post-exit context: always fetch ~5 calendar days past the exit so the user can
    // see the following trend (not just up to a few hours after exit).
    const postExitPadMs = 5 * 86_400_000
    period1 = Math.floor((fromMs - Math.max(padding, lookbackMs)) / 1000)
    period2 = Math.ceil((hasExit
      ? toMs + Math.max(padding, postExitPadMs)
      : Math.max(toMs + padding, Date.now())
    ) / 1000)
  }

  period1 = clampPeriod1ForRequestedInterval(period1, requiredStartMs, timeframe)
  let interval = pickInterval(spanMs, period1 * 1000, timeframe, requiredStartMs)

  const cacheable = timeframe === '5m' && !!exitTime && requiredStartMs < Date.now() - AGE_5M
  const cacheKey = [symbol, timeframe, entryTime ?? '', exitTime ?? '', p1Param ?? '', p2Param ?? ''].join('|')
  if (cacheable) {
    const hit = polygonResponseCache.get(cacheKey)
    if (hit && Date.now() - hit.at < POLYGON_CACHE_TTL_MS) {
      return NextResponse.json(hit.payload, { headers: { 'Cache-Control': 'private, max-age=3600' } })
    }
  }

  // For 1D charts on closed trades: cap period2 at end of exit calendar day + 5 extra days
  // so the post-trade trend is visible (was 2 days previously).
  if (interval === '1d' && exitTime && !Number.isNaN(exitMs)) {
    const exitNextDayStartSec = nextUtcDayStartSec(exitMs)
    period2 = Math.min(period2, exitNextDayStartSec + 5 * 86400)
  }

  // Polygon (Massive) backfill: Yahoo only keeps 5-minute bars for ~60 days,
  // so when the trade itself is older than that and a Polygon key is
  // configured, serve true 5m candles from Polygon instead of downgrading.
  let candles: Candle[] | null = null
  let usedPolygon = false
  if (timeframe === '5m' && requiredStartMs < Date.now() - AGE_5M && process.env.POLYGON_API_KEY) {
    candles = await fetchPolygonCandles(symbol, period1, period2)
    if (candles) {
      interval = '5m'
      usedPolygon = true
    }
  }

  const dailyContextPromise = interval === '1d' || interval === '1wk'
    ? null
    : fetchDailyContext(symbol, period1, period2)

  // Daily charts: fetch extra warmup history before period1 so long-period
  // moving averages (SMA 200) are already defined at the left edge of the
  // visible window. With only the standard 365-day lookback, the first
  // SMA 200 value lands ~200 bars into the series — well inside the visible
  // window — so the line renders conspicuously short. The warmup bars only
  // feed indicator calculation: period1 itself is unchanged, so interval
  // picking, age clamping, the visible range, and arrow placement are all
  // computed exactly as before, and the extra bars sit off-screen to the
  // left. Explicit period1/period2 (datafeed) requests are excluded — they
  // must receive exactly the range they asked for.
  const WARMUP_1D_SEC = 300 * 86400
  const fetchPeriod1 = interval === '1d' && !(p1Param && p2Param)
    ? period1 - WARMUP_1D_SEC
    : period1

  if (!candles) {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&period1=${fetchPeriod1}&period2=${period2}&includePrePost=false`

    let response: Response
    try {
      response = await fetch(url, { cache: 'no-store' })
    } catch {
      return NextResponse.json({ error: 'Failed to fetch market chart data' }, { status: 502 })
    }

    if (!response.ok) {
      return NextResponse.json({ error: 'Market data source error' }, { status: 502 })
    }

    const payload = (await response.json()) as YahooChartResponse
    const parsed = parseYahooCandles(payload)
    candles = parsed.candles

    if (candles.length === 0 && parsed.droppedDateKeys.length === 0) {
      return NextResponse.json({ error: 'No chart candles available' }, { status: 404 })
    }

    // Yahoo Finance sometimes returns two entries for the same calendar day on 1D charts
    // (e.g. one at midnight UTC and one at market open). Deduplicate by date, then
    // rebuild any session Yahoo's lagging daily dataset dropped (null close) or
    // omitted — including the latest completed session, not just entry/exit/today.
    if (interval === '1d') {
      candles = await rebuildMissingDailyCandles(
        symbol,
        deduplicateDailyCandles(candles),
        parsed.droppedDateKeys,
        period2,
        [
          dateKeyInMarketTimeZone(entryMs),
          exitTime ? dateKeyInMarketTimeZone(exitMs) : null,
        ],
      )
    }

  // Repair corrupt volume values (Yahoo sometimes returns placeholder values like 745).
  // Re-fetches the affected days at 1h resolution and sums hourly volumes.
    candles = await repairCorruptVolume(symbol, candles)
  }
  const dailyCandles = dailyContextPromise ? await dailyContextPromise : candles

  const visiblePreMs = Math.max(spanMs * 0.8, Math.floor(lookbackMs * 0.6))
  // Show ~3 calendar days of context after exit on every timeframe so the trend
  // following the trade is visible without manual scrolling.
  const visiblePostMs = 3 * 86_400_000
  const visibleFrom = Math.floor((entryMs - visiblePreMs) / 1000)
  // For open trades (no exitTime), extend visible range to now so today's candles are visible
  const visibleToMs = exitTime ? exitMs : Math.max(exitMs, Date.now())
  const visibleTo   = Math.ceil((visibleToMs + visiblePostMs) / 1000)

  const payloadOut = {
    symbol, interval, timeframe, candles, dailyCandles,
    entryTimeSec: entryTime ? Math.floor(entryMs / 1000) : null,
    exitTimeSec:  exitTime  ? Math.floor(exitMs  / 1000) : null,
    visibleRange: { from: visibleFrom, to: visibleTo },
  }
  if (cacheable && usedPolygon) {
    if (polygonResponseCache.size > 100) polygonResponseCache.clear()
    polygonResponseCache.set(cacheKey, { at: Date.now(), payload: payloadOut })
  }
  return NextResponse.json(payloadOut, cacheable && usedPolygon
    ? { headers: { 'Cache-Control': 'private, max-age=3600' } }
    : undefined)
}
