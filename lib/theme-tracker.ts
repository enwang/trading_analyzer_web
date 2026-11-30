// Theme Tracker data: for each theme, a representative ETF is tracked via
// Yahoo Finance daily bars. "Today" is the live price vs the last completed
// daily close; "1W" is the live price vs the close 5 trading days back;
// "1M" is the live price vs the close 21 trading days back (null when fewer
// than 22 closes are available); "YTD" is the live price vs the last
// completed close of the previous calendar year (null when the history
// doesn't reach the prior year-end).

export interface ThemeDefinition {
  name: string
  ticker: string
}

export interface ThemeQuote {
  name: string
  ticker: string
  price: number | null
  today: number | null
  w1: number | null
  m1: number | null
  ytd: number | null
}

export const THEMES: ThemeDefinition[] = [
  { name: 'Bitcoin Miners', ticker: 'WGMI' },
  { name: 'Cybersecurity', ticker: 'CIBR' },
  { name: 'Quantum', ticker: 'QTUM' },
  { name: 'Robotics', ticker: 'BOTZ' },
  { name: 'Genomics', ticker: 'ARKG' },
  { name: 'Software', ticker: 'IGV' },
  { name: 'Semiconductors', ticker: 'SOXX' },
  { name: 'Telecom', ticker: 'IYZ' },
  { name: 'Steel', ticker: 'SLX' },
  { name: 'Oil & Gas', ticker: 'XOP' },
  { name: 'AI', ticker: 'AIQ' },
  { name: 'Industrials', ticker: 'XLI' },
  { name: 'Solar', ticker: 'TAN' },
  { name: 'Social Media', ticker: 'SOCL' },
  { name: 'Aerospace', ticker: 'ITA' },
  { name: 'Biotechnology', ticker: 'XBI' },
  { name: 'Materials', ticker: 'XLB' },
  { name: 'HealthCare', ticker: 'XLV' },
  { name: 'Home Construction', ticker: 'ITB' },
  { name: 'Gold Miners', ticker: 'GDX' },
  { name: 'Silver Miners', ticker: 'SIL' },
  { name: 'Growth Stocks', ticker: 'IWF' },
  { name: 'China Internet', ticker: 'KWEB' },
  { name: 'Medical', ticker: 'IHI' },
  { name: 'Real Estate', ticker: 'XLRE' },
  { name: 'Airlines', ticker: 'JETS' },
  { name: 'Banks', ticker: 'KBE' },
  { name: 'Bitcoin', ticker: 'IBIT' },
  { name: 'Retail', ticker: 'XRT' },
  { name: 'Transports', ticker: 'IYT' },
  { name: 'Utilities', ticker: 'XLU' },
]

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: { regularMarketPrice?: number | null }
      timestamp?: number[]
      indicators?: {
        quote?: Array<{ close?: Array<number | null> }>
      }
    }>
    error?: { description?: string }
  }
}

const NY_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

function nyDateString(epochSeconds: number): string {
  return NY_DATE.format(new Date(epochSeconds * 1000))
}

function pctChange(price: number, base: number): number {
  return Math.round((price / base - 1) * 10000) / 100
}

async function fetchThemeQuote({ name, ticker }: ThemeDefinition): Promise<ThemeQuote> {
  const empty: ThemeQuote = { name, ticker, price: null, today: null, w1: null, m1: null, ytd: null }
  try {
    // 2y of daily bars guarantees enough completed closes for the 21-day
    // 1M base even around holidays, and always includes the prior
    // year-end close needed for the YTD base.
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      ticker
    )}?range=2y&interval=1d`
    // No custom User-Agent: Yahoo's chart API accepts the default fetch
    // client (same pattern as /api/market/quotes), while a browser UA from
    // datacenter IPs gets rejected.
    const response = await fetch(url, { cache: 'no-store' })
    if (!response.ok) return empty

    const payload = (await response.json()) as YahooChartResponse
    const result = payload.chart?.result?.[0]
    const price = result?.meta?.regularMarketPrice
    if (typeof price !== 'number' || !Number.isFinite(price)) return empty

    const timestamps = result?.timestamp ?? []
    const closes = result?.indicators?.quote?.[0]?.close ?? []
    const todayNy = nyDateString(Math.floor(Date.now() / 1000))

    // Completed bars: dated before today in New York, with a real close.
    // Today's partial bar (if present) is excluded.
    const completed: number[] = []
    const completedDates: string[] = []
    for (let i = 0; i < timestamps.length; i++) {
      const close = closes[i]
      if (close == null || !Number.isFinite(close)) continue
      const date = nyDateString(timestamps[i])
      if (date < todayNy) {
        completed.push(close)
        completedDates.push(date)
      }
    }
    if (completed.length === 0) return { ...empty, price }

    const lastClose = completed[completed.length - 1]
    const weekBase =
      completed.length >= 5 ? completed[completed.length - 5] : completed[0]
    // 1M base: the completed close 21 trading days before the live price,
    // i.e. 21 entries back from the end of the completed list counting the
    // live price as the 22nd close. Fewer closes than that → null.
    const monthBase =
      completed.length >= 21 ? completed[completed.length - 21] : null
    // YTD base: the last completed close dated before Jan 1 of the current
    // year (the final trading day of last year). Bars are chronological, so
    // the last close before the cutoff wins. No bar that old → null.
    const yearStart = `${todayNy.slice(0, 4)}-01-01`
    let yearEndBase: number | null = null
    for (let i = 0; i < completed.length; i++) {
      if (completedDates[i] < yearStart) yearEndBase = completed[i]
      else break
    }

    return {
      name,
      ticker,
      price,
      today: pctChange(price, lastClose),
      w1: pctChange(price, weekBase),
      m1: monthBase != null ? pctChange(price, monthBase) : null,
      ytd: yearEndBase != null ? pctChange(price, yearEndBase) : null,
    }
  } catch {
    return empty
  }
}

export async function fetchThemeQuotes(): Promise<ThemeQuote[]> {
  // Fetch in small batches: dozens of simultaneous chart requests can trip
  // Yahoo's rate limiting from shared datacenter egress IPs.
  const BATCH_SIZE = 6
  const results: ThemeQuote[] = []
  for (let i = 0; i < THEMES.length; i += BATCH_SIZE) {
    const batch = await Promise.all(THEMES.slice(i, i + BATCH_SIZE).map(fetchThemeQuote))
    results.push(...batch)
  }
  return results
}
