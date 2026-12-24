export interface Candle {
  time: number   // Unix seconds
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

const MARKET_TIME_ZONE = 'America/New_York'
const MARKET_CLOCK_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function nextUtcDayStartSec(ms: number): number {
  const day = 86_400_000
  return Math.floor(ms / day + 1) * 86400
}

export function dateKeyInMarketTimeZone(ms: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MARKET_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms))

  const year = parts.find((p) => p.type === 'year')?.value
  const month = parts.find((p) => p.type === 'month')?.value
  const day = parts.find((p) => p.type === 'day')?.value

  if (!year || !month || !day) {
    return new Date(ms).toISOString().slice(0, 10)
  }

  return `${year}-${month}-${day}`
}

function regularSessionMinute(ms: number): number | null {
  const parts = MARKET_CLOCK_FORMATTER.formatToParts(new Date(ms))
  const hour = Number(parts.find((part) => part.type === 'hour')?.value)
  const minute = Number(parts.find((part) => part.type === 'minute')?.value)
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null

  const minuteOfDay = hour * 60 + minute
  const marketOpen = 9 * 60 + 30
  const marketClose = 16 * 60
  return minuteOfDay >= marketOpen && minuteOfDay < marketClose
    ? minuteOfDay - marketOpen
    : null
}

/**
 * Match the TradingView Swing Data intraday RVOL calculation: cumulative RTH
 * volume versus the average cumulative volume at the same minute over the
 * previous five regular sessions.
 */
export function calculateIntradayRvol(candles: Candle[], lookbackDays = 5) {
  const cumulativeByDate = new Map<string, Map<number, number>>()
  const completedDates: string[] = []
  let currentDate: string | null = null
  let cumulativeVolume = 0
  let lastRvol: number | null = null

  return candles.flatMap((candle) => {
    const date = dateKeyInMarketTimeZone(candle.time * 1000)
    const minute = regularSessionMinute(candle.time * 1000)

    if (minute != null) {
      if (date !== currentDate) {
        if (currentDate != null) completedDates.push(currentDate)
        currentDate = date
        cumulativeVolume = 0
        cumulativeByDate.set(date, new Map())
      }

      cumulativeVolume += candle.volume ?? 0
      const history = completedDates
        .slice(-lookbackDays)
        .flatMap((priorDate) => {
          const value = cumulativeByDate.get(priorDate)?.get(minute)
          return value != null && value > 0 ? [value] : []
        })

      if (history.length > 0) {
        const average = history.reduce((sum, value) => sum + value, 0) / history.length
        lastRvol = average > 0 ? cumulativeVolume / average : null
      }

      cumulativeByDate.get(date)!.set(minute, cumulativeVolume)
    }

    return lastRvol == null ? [] : [{ time: candle.time, value: lastRvol }]
  })
}

export interface LogicalRange {
  from: number
  to: number
}

export interface MacdPeriods {
  fast: number
  slow: number
  signal: number
}

export type DefaultTradeChartTimeframe = '5' | '1D'

/**
 * Wilson's default: 5-minute only when every execution happened on the
 * same market day. Any execution on another day defaults to daily. An
 * open trade entered on an earlier day is also daily, even if it has only
 * one execution so far.
 */
export function getDefaultTradeChartTimeframe(
  entryTime: string | null,
  exitTime: string | null,
  executionLegs?: Array<{ time: string }> | null,
  nowMs = Date.now(),
): DefaultTradeChartTimeframe {
  if (!entryTime) return '1D'
  const entryMs = Date.parse(entryTime)
  if (!Number.isFinite(entryMs)) return '1D'

  const entryDate = dateKeyInMarketTimeZone(entryMs)
  const executionTimes = executionLegs?.length
    ? executionLegs.map((leg) => Date.parse(leg.time))
    : [entryMs, ...(exitTime ? [Date.parse(exitTime)] : [])]

  if (executionTimes.some((ms) => !Number.isFinite(ms) || dateKeyInMarketTimeZone(ms) !== entryDate)) {
    return '1D'
  }

  const exitMs = exitTime ? Date.parse(exitTime) : NaN
  const holdEndMs = Number.isFinite(exitMs) ? exitMs : nowMs
  if (dateKeyInMarketTimeZone(holdEndMs) !== entryDate) return '1D'

  return '5'
}

export function macdPeriodsForTimeframe(timeframe: string): MacdPeriods {
  return timeframe === '5' || timeframe === '60'
    ? { fast: 6, slow: 20, signal: 9 }
    : { fast: 12, slow: 26, signal: 9 }
}

function nearestCandleIndex(candles: Candle[], targetTime: number): number {
  if (candles.length === 0) return -1
  let low = 0
  let high = candles.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (candles[middle].time < targetTime) low = middle + 1
    else high = middle
  }

  if (low === 0) return 0
  const previous = low - 1
  return Math.abs(candles[low].time - targetTime) < Math.abs(candles[previous].time - targetTime)
    ? low
    : previous
}

/**
 * TradingView-like initial 5-minute viewport. Keep roughly 110 bars on screen,
 * show both ends of a compact closed trade, and avoid crushing long holds into
 * an unreadable intraday chart by focusing on the exit.
 */
export function calculateTradeChartLogicalRange(
  candles: Candle[],
  entryTimeSec: number | null,
  exitTimeSec: number | null,
): LogicalRange | null {
  if (candles.length === 0 || entryTimeSec == null) return null

  const targetBars = 110
  const entryIndex = nearestCandleIndex(candles, entryTimeSec)
  const maxIndex = candles.length - 1
  let from: number
  let to: number

  if (exitTimeSec == null) {
    // Leave more space to the right so price action after entry remains visible.
    from = entryIndex - 32
    to = entryIndex + 78
  } else {
    const exitIndex = nearestCandleIndex(candles, exitTimeSec)
    const firstIndex = Math.min(entryIndex, exitIndex)
    const lastIndex = Math.max(entryIndex, exitIndex)
    const tradeBars = lastIndex - firstIndex

    if (tradeBars <= 130) {
      const padding = Math.max(14, Math.ceil((targetBars - tradeBars) / 2))
      from = firstIndex - padding
      to = lastIndex + padding
    } else {
      // For long holds, preserve readable 5-minute candles around the exit.
      from = exitIndex - 78
      to = exitIndex + 32
    }
  }

  if (from < 0) {
    to += -from
    from = 0
  }
  const maxTo = maxIndex + 8
  if (to > maxTo) {
    from = Math.max(0, from - (to - maxTo))
    to = maxTo
  }

  return { from, to }
}

export interface PriceBasisAnchor {
  price: number        // a recorded fill price (trade-time basis)
  candleClose: number  // close of the candle that fill belongs to (series basis)
}

// Market-data series are split-adjusted retroactively, while a trade's
// recorded fills are the prices actually paid at the time. After a split
// (e.g. SNDK 8:1 on 2026-11-20), the two bases differ by the split factor,
// so comparing fill prices against the series directly is off by that
// multiple: chart arrows land far off-scale and MFE/MAE explode. Detect the
// factor from anchor fills vs the closes of their own candles.
//
// anchors[0] must be the entry fill: it is the primary anchor, because
// secondary anchors can be noisy — a weighted-average exit price spanning
// several days need not match any single day's close, and must not veto an
// otherwise clear basis change. Returns 1 when the entry fill already
// shares the series basis, or when another fill sits on the series basis
// while the entry does not (basis changed mid-trade — no single factor
// maps every fill, so leave the trade untouched).
export function detectPriceBasisFactor(anchors: PriceBasisAnchor[]): number {
  const ratios = anchors
    .filter((a) => Number.isFinite(a.price) && Number.isFinite(a.candleClose) && a.price > 0 && a.candleClose > 0)
    .map((a) => a.price / a.candleClose)
  if (ratios.length === 0) return 1
  const primary = ratios[0]
  if (!Number.isFinite(primary) || primary <= 0) return 1
  if (primary >= 0.9 && primary <= 1.1) return 1
  const others = ratios.slice(1)
  if (others.some((r) => r >= 0.85 && r <= 1.18)) return 1
  const medianOf = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b)
    const m = Math.floor(s.length / 2)
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2
  }
  const sane = (f: number) => (f >= 0.05 && f <= 20 ? f : 1)
  // If 2+ secondary anchors agree with each other but not with the entry
  // anchor (e.g. a bad entry-day candle), trust the agreeing majority.
  if (others.length >= 2) {
    const m = medianOf(others)
    if (others.every((r) => Math.abs(r / m - 1) <= 0.07) && Math.abs(primary / m - 1) > 0.07) {
      return sane(m)
    }
  }
  // All anchors roughly agree — use their median.
  const median = medianOf(ratios)
  if (ratios.every((r) => Math.abs(r / median - 1) <= 0.07)) return sane(median)
  // Anchors disagree (noisy secondary anchor): fall back to the entry
  // anchor alone — one real fill against its own candle's close.
  return sane(primary)
}

export function synthesizeDailyCandle(candles: Candle[]): Candle | null {
  if (candles.length === 0) return null

  let high = Number.NEGATIVE_INFINITY
  let low = Number.POSITIVE_INFINITY
  let volume = 0
  let hasVolume = false

  for (const candle of candles) {
    high = Math.max(high, candle.high)
    low = Math.min(low, candle.low)
    if (candle.volume != null) {
      volume += candle.volume
      hasVolume = true
    }
  }

  const first = candles[0]
  const last = candles[candles.length - 1]

  return {
    time: first.time,
    open: first.open,
    high,
    low,
    close: last.close,
    volume: hasVolume ? volume : null,
  }
}

/**
 * Yahoo Finance sometimes returns two entries for the same calendar day on 1D charts
 * (e.g. one at midnight UTC and one at market open UTC). Keep the candle with higher
 * volume — the full-session candle always has more volume than a partial snapshot.
 */
export function deduplicateDailyCandles(candles: Candle[]): Candle[] {
  const byDate = new Map<string, Candle>()
  for (const c of candles) {
    const date = new Date(c.time * 1000).toISOString().slice(0, 10)
    const existing = byDate.get(date)
    if (
      !existing ||
      (c.volume ?? 0) > (existing.volume ?? 0) ||
      ((c.volume ?? 0) === (existing.volume ?? 0) && c.time > existing.time)
    ) {
      byDate.set(date, c)
    }
  }
  return Array.from(byDate.values()).sort((a, b) => a.time - b.time)
}

function addDaysToDateKey(dateKey: string, days: number): string {
  const ms = Date.parse(`${dateKey}T00:00:00Z`) + days * 86_400_000
  return new Date(ms).toISOString().slice(0, 10)
}

export interface DailyRebuildCandidateInput {
  /** Market date keys that must have a candle (entry / exit). */
  requiredDateKeys: Array<string | null | undefined>
  /** Today's market date key. */
  latestDateKey: string
  /** Last date key present in the daily series, if any. */
  lastDateKey: string | null
  /** Date keys Yahoo returned with a null OHLC field (dropped upstream). */
  droppedDateKeys?: string[]
  /** Do not rebuild past the chart's requested end date. */
  maxDateKey: string
  /** 5m data only reaches back ~60 days; older rebuilds cannot succeed. */
  earliestDateKey: string
}

/**
 * Which daily candles to rebuild from 5m data.
 *
 * Yahoo's daily dataset regularly lags: the most recent completed session
 * comes back with close=null (or is omitted entirely) for hours after the
 * close, so the upstream null-filter drops that candle. Rebuilding only the
 * entry/exit/today dates misses it the next morning — a trade that exited
 * two days ago then shows no candle for yesterday. Cover every dropped date
 * and every calendar date after the last present candle up to the earlier of
 * today and the chart's requested end (weekends/holidays simply synthesize
 * to null). Capped so a delisted symbol cannot fan out into many fetches.
 */
export function dailyRebuildCandidateDateKeys(input: DailyRebuildCandidateInput): string[] {
  const { latestDateKey, lastDateKey, maxDateKey, earliestDateKey } = input
  const dropped = new Set(input.droppedDateKeys ?? [])
  const endDateKey = latestDateKey < maxDateKey ? latestDateKey : maxDateKey
  const candidates = new Set<string>()

  for (const dateKey of input.requiredDateKeys) {
    if (dateKey) candidates.add(dateKey)
  }
  candidates.add(latestDateKey)
  for (const dateKey of dropped) candidates.add(dateKey)
  if (lastDateKey) {
    for (let i = 1; i <= 10; i++) {
      const dateKey = addDaysToDateKey(lastDateKey, i)
      if (dateKey > endDateKey) break
      candidates.add(dateKey)
    }
  }

  return Array.from(candidates)
    .filter((dateKey) => (
      dateKey <= endDateKey
      && dateKey >= earliestDateKey
      && (
        !lastDateKey
        || dateKey > lastDateKey
        || dateKey === latestDateKey
        || dropped.has(dateKey)
      )
    ))
    .sort()
    .slice(-14)
}

/**
 * Detect candles with corrupt volume (Yahoo Finance sometimes returns placeholder
 * values like 745). A candle is corrupt if its volume is < 1% of the local median
 * (±10 candle window). Returns the indices of corrupt candles.
 */
export function findCorruptVolumeIndices(candles: Candle[]): Set<number> {
  const corrupt = new Set<number>()
  if (candles.length < 5) return corrupt

  const volumes = candles.map(c => c.volume ?? 0)

  for (let i = 0; i < candles.length; i++) {
    const vol = candles[i].volume
    if (vol == null || vol === 0) continue

    const lo = Math.max(0, i - 10)
    const hi = Math.min(candles.length - 1, i + 10)
    const window = volumes.slice(lo, hi + 1).filter(v => v > 0)
    if (window.length < 3) continue

    const sorted = [...window].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]

    if (median > 0 && vol < median * 0.01) {
      corrupt.add(i)
    }
  }

  return corrupt
}

/**
 * For candles with corrupt volume, fetch 1h data from Yahoo Finance and sum
 * the hourly volumes to reconstruct the true daily volume. 1h data is available
 * for up to 730 days so covers all historical 1D candles we'd show.
 * Falls back to null if the hourly fetch fails.
 */
export async function repairCorruptVolume(symbol: string, candles: Candle[]): Promise<Candle[]> {
  const corruptIdx = findCorruptVolumeIndices(candles)
  if (corruptIdx.size === 0) return candles

  // Collect the corrupt dates (YYYY-MM-DD in UTC)
  const corruptDates = new Set(
    [...corruptIdx].map(i => new Date(candles[i].time * 1000).toISOString().slice(0, 10))
  )

  // Fetch 1h data spanning all corrupt dates in one request
  const times = [...corruptIdx].map(i => candles[i].time)
  const period1 = Math.min(...times) - 86400       // 1 day before first corrupt candle
  const period2 = Math.max(...times) + 2 * 86400   // 2 days after last corrupt candle

  let hourlyVolByDate: Map<string, number> | null = null
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1h&period1=${period1}&period2=${period2}&includePrePost=false`
    const res = await fetch(url, { cache: 'no-store' })
    if (res.ok) {
      const data = await res.json() as {
        chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ volume?: (number | null)[] }> } }> }
      }
      const result = data.chart?.result?.[0]
      const timestamps = result?.timestamp ?? []
      const volumes = result?.indicators?.quote?.[0]?.volume ?? []

      hourlyVolByDate = new Map<string, number>()
      for (let i = 0; i < timestamps.length; i++) {
        const date = new Date(timestamps[i] * 1000).toISOString().slice(0, 10)
        if (!corruptDates.has(date)) continue
        const v = volumes[i]
        if (v != null && v > 0) {
          hourlyVolByDate.set(date, (hourlyVolByDate.get(date) ?? 0) + v)
        }
      }
    }
  } catch {
    // fall through — corrupt candles will be nulled out
  }

  return candles.map((c, i) => {
    if (!corruptIdx.has(i)) return c
    const date = new Date(c.time * 1000).toISOString().slice(0, 10)
    const repairedVol = hourlyVolByDate?.get(date) ?? null
    return { ...c, volume: repairedVol }
  })
}
