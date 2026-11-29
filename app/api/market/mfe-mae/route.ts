import { NextResponse } from 'next/server'
import { detectPriceBasisFactor } from '@/lib/market/chart-utils'

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: {
        regularMarketPrice?: number | null
      }
      timestamp?: number[]
      indicators?: {
        quote?: Array<{
          high?: Array<number | null>
          low?: Array<number | null>
          close?: Array<number | null>
        }>
      }
    }>
  }
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const symbol     = searchParams.get('symbol')
  const entryTime  = searchParams.get('entryTime')
  const exitTime   = searchParams.get('exitTime')
  const side       = searchParams.get('side') as 'long' | 'short' | null
  const entryPrice = Number(searchParams.get('entryPrice'))
  const shares     = Number(searchParams.get('shares'))
  // Optional second basis anchor: the recorded exit fill.
  const exitPriceRaw = Number(searchParams.get('exitPrice'))
  const exitPrice = Number.isFinite(exitPriceRaw) && exitPriceRaw > 0 ? exitPriceRaw : null

  if (!symbol || !entryTime || !exitTime || !side || !Number.isFinite(entryPrice) || !Number.isFinite(shares)) {
    return NextResponse.json({ error: 'symbol, entryTime, exitTime, side, entryPrice, shares are required' }, { status: 400 })
  }

  const entryMs = Date.parse(entryTime)
  const exitMs  = Date.parse(exitTime)
  if (Number.isNaN(entryMs) || Number.isNaN(exitMs)) {
    return NextResponse.json({ error: 'Invalid entryTime or exitTime' }, { status: 400 })
  }

  // Choose interval by age — finest resolution available for the data's age.
  const ageMs = Date.now() - entryMs
  const DAY   = 86_400_000

  let interval: string
  if (ageMs <= 7 * DAY)        interval = '1m'
  else if (ageMs <= 60 * DAY)  interval = '5m'
  else                         interval = '1d'

  // Fetch slightly wider than the trade to ensure the boundary candles are included
  const period1 = Math.floor((entryMs - 60_000) / 1000)   // pull back so entry candle is fetched
  const period2 = Math.ceil((exitMs  + 60_000) / 1000)

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&period1=${period1}&period2=${period2}&includePrePost=false`

  let response: Response
  try {
    response = await fetch(url, { cache: 'no-store' })
  } catch {
    return NextResponse.json({ error: 'Failed to fetch market data' }, { status: 502 })
  }

  if (!response.ok) {
    return NextResponse.json({ error: 'Market data source error' }, { status: 502 })
  }

  const payload    = (await response.json()) as YahooChartResponse
  const result     = payload.chart?.result?.[0]
  const timestamps  = result?.timestamp ?? []
  const quote       = result?.indicators?.quote?.[0]
  const highs       = quote?.high   ?? []
  const lows        = quote?.low    ?? []
  const closes      = quote?.close  ?? []
  const marketPrice = result?.meta?.regularMarketPrice

  if (!timestamps.length) {
    return NextResponse.json({ error: 'No market data available for this symbol/timeframe' }, { status: 404 })
  }

  // Map interval string to its duration so we can test candle overlap with the trade window.
  // A candle [candleMs, candleMs+intervalMs) is valid if it overlaps [entryMs, exitMs]:
  //   candleMs + intervalMs > entryMs  →  candle hasn't fully ended before entry
  //   candleMs <= exitMs               →  candle started at or before exit
  const intervalDurationMs: Record<string, number> = {
    '1m': 60_000, '2m': 120_000, '5m': 300_000, '15m': 900_000,
    '30m': 1_800_000, '60m': 3_600_000, '1h': 3_600_000, '1d': 86_400_000,
  }
  const candleDurationMs = intervalDurationMs[interval] ?? 60_000

  let maxHigh    = -Infinity
  let minLow     = +Infinity
  let maxHighMs  = 0
  let minLowMs   = 0
  let lastClose: number | null = null
  let entryCandleClose: number | null = null
  let exitCandleClose: number | null = null
  let hasData    = false

  for (let i = 0; i < timestamps.length; i++) {
    const candleMs = timestamps[i] * 1000
    // Exclude candles that ended before entry or started after exit
    if (candleMs + candleDurationMs <= entryMs) continue
    if (candleMs > exitMs) continue
    const h = highs[i]
    const l = lows[i]
    if (h == null || !Number.isFinite(h) || l == null || !Number.isFinite(l)) continue
    if (h > maxHigh) { maxHigh = h; maxHighMs = candleMs }
    if (l < minLow)  { minLow  = l; minLowMs  = candleMs }
    const c = closes[i]
    if (c != null && Number.isFinite(c)) {
      lastClose = c
      if (entryCandleClose == null) entryCandleClose = c
      exitCandleClose = c
    }
    hasData = true
  }

  if (!hasData) {
    return NextResponse.json({ error: 'No candles found within trade window' }, { status: 404 })
  }

  // Price-basis factor: Yahoo's series is split-adjusted retroactively,
  // the recorded fills are not. When a split landed after the trade, the
  // raw extremes sit a split-multiple away from the fills (SNDK 8:1) and
  // MFE/MAE explode. Detect the multiple from the entry/exit fills vs
  // their own candles' closes and convert the extremes back to the
  // trade-time basis before comparing. 1 when bases already match.
  const basisFactor = detectPriceBasisFactor([
    ...(entryCandleClose != null ? [{ price: entryPrice, candleClose: entryCandleClose }] : []),
    ...(exitPrice != null && exitCandleClose != null ? [{ price: exitPrice, candleClose: exitCandleClose }] : []),
  ])
  const maxHighAdj = maxHigh * basisFactor
  const minLowAdj  = minLow  * basisFactor

  const absShares = Math.abs(shares)

  let mfe: number
  let mae: number

  if (side === 'long') {
    mfe = Math.max(0, maxHighAdj - entryPrice) * absShares
    mae = Math.max(0, entryPrice - minLowAdj)  * absShares
  } else {
    mfe = Math.max(0, entryPrice - minLowAdj)  * absShares
    mae = Math.max(0, maxHighAdj - entryPrice) * absShares
  }

  const cost = entryPrice * absShares
  const mfePct = cost > 0 ? mfe / cost : 0
  const maePct = cost > 0 ? mae / cost : 0

  const lastPrice = (typeof marketPrice === 'number' && Number.isFinite(marketPrice))
    ? marketPrice
    : lastClose

  return NextResponse.json({ mfe, mae, mfePct, maePct, interval, maxHigh: maxHighAdj, minLow: minLowAdj, maxHighTime: new Date(maxHighMs).toISOString(), minLowTime: new Date(minLowMs).toISOString(), lastPrice })
}
