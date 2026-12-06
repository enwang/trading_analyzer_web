'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ThemeQuote } from '@/lib/theme-tracker'
import { readThemeCache, writeThemeCache } from '@/lib/theme-cache'
import type { EtfHolding } from '@/lib/theme-holdings'

type Period = 'today' | 'w1' | 'm1' | 'ytd'

const REFRESH_MS = 60_000

const PT_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
})

interface ThemeTrackerResponse {
  themes: ThemeQuote[]
  updatedAt: string
}

interface ThemeHoldingsResponse {
  etf: string
  holdings: EtfHolding[]
}

type HoldingsState =
  | { status: 'loading' }
  | { status: 'loaded'; holdings: EtfHolding[] }
  | { status: 'error' }

type HoldingsSortKey = 'weight' | 'change'

interface HoldingsSort {
  key: HoldingsSortKey
  dir: 'asc' | 'desc'
}

const DEFAULT_HOLDINGS_SORT: HoldingsSort = { key: 'weight', dir: 'desc' }

const PERIOD_LABELS: Record<Period, string> = {
  today: 'Today',
  w1: '1W',
  m1: '1M',
  ytd: 'YTD',
}

function sortHoldings(
  holdings: EtfHolding[],
  sort: HoldingsSort,
  period: Period
): EtfHolding[] {
  const sorted = [...holdings]
  if (sort.key === 'weight') {
    sorted.sort((a, b) =>
      sort.dir === 'desc' ? b.weight - a.weight : a.weight - b.weight
    )
    return sorted
  }
  // Change (for the selected period): rows without a value always sort
  // last, in both directions.
  sorted.sort((a, b) => {
    const av = a[period]
    const bv = b[period]
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    return sort.dir === 'desc' ? bv - av : av - bv
  })
  return sorted
}

function formatPct(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`
}

export function ThemeTracker() {
  const [period, setPeriod] = useState<Period>('today')
  const [themes, setThemes] = useState<ThemeQuote[] | null>(null)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [error, setError] = useState(false)
  // True once the localStorage cache has been checked on mount. Until then
  // nothing is rendered below the header, so a warm cache never flashes the
  // "Loading theme data…" state before the cached list paints.
  const [cacheChecked, setCacheChecked] = useState(false)
  const [expandedTicker, setExpandedTicker] = useState<string | null>(null)
  const [holdingsByTicker, setHoldingsByTicker] = useState<
    Record<string, HoldingsState>
  >({})
  const [sortByTicker, setSortByTicker] = useState<
    Record<string, HoldingsSort>
  >({})
  const holdingsStateRef = useRef<Record<string, HoldingsState>>({})
  const inFlightRef = useRef<Set<string>>(new Set())
  const prefetchStartedRef = useRef(false)

  useEffect(() => {
    holdingsStateRef.current = holdingsByTicker
  }, [holdingsByTicker])

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/theme-tracker', { cache: 'no-store' })
      if (!res.ok) throw new Error('theme tracker fetch failed')
      const data = (await res.json()) as ThemeTrackerResponse
      setThemes(data.themes)
      setUpdatedAt(data.updatedAt)
      setError(false)
      writeThemeCache(data.themes, data.updatedAt)
    } catch {
      setError(true)
    }
  }, [])

  // Hydrate from the localStorage cache first: with a warm cache the list
  // renders immediately, and load() below refreshes it in the background.
  useEffect(() => {
    const cached = readThemeCache()
    if (cached) {
      setThemes(cached.themes)
      setUpdatedAt(cached.updatedAt)
    }
    setCacheChecked(true)
  }, [])

  useEffect(() => {
    void load()
    const id = setInterval(() => void load(), REFRESH_MS)
    return () => clearInterval(id)
  }, [load])

  const loadHoldings = useCallback(async (ticker: string) => {
    // Dedupe: never run two fetches for the same ticker, and never refetch
    // holdings that already loaded (prefetch and click share this path).
    if (inFlightRef.current.has(ticker)) return
    if (holdingsStateRef.current[ticker]?.status === 'loaded') return
    inFlightRef.current.add(ticker)
    setHoldingsByTicker((prev) => ({
      ...prev,
      [ticker]: { status: 'loading' },
    }))
    try {
      const res = await fetch(
        `/api/theme-holdings?etf=${encodeURIComponent(ticker)}`,
        { cache: 'no-store' }
      )
      if (!res.ok) throw new Error('holdings fetch failed')
      const data = (await res.json()) as ThemeHoldingsResponse
      setHoldingsByTicker((prev) => ({
        ...prev,
        [ticker]: { status: 'loaded', holdings: data.holdings },
      }))
    } catch {
      setHoldingsByTicker((prev) => ({
        ...prev,
        [ticker]: { status: 'error' },
      }))
    } finally {
      inFlightRef.current.delete(ticker)
    }
  }, [])

  // Prefetch holdings for every theme once the list has rendered, in small
  // concurrent batches, so expanding a theme is instant. Runs once per page
  // load; the 60s theme refresh does not retrigger it.
  useEffect(() => {
    if (!themes || prefetchStartedRef.current) return
    prefetchStartedRef.current = true
    const queue = themes.map((theme) => theme.ticker)
    const runWorker = async () => {
      while (queue.length > 0) {
        const ticker = queue.shift()
        if (!ticker) break
        await loadHoldings(ticker)
      }
    }
    void Promise.all([
      runWorker(),
      runWorker(),
      runWorker(),
      runWorker(),
    ])
  }, [themes, loadHoldings])

  // Column sort for an expanded holdings panel, kept per theme ticker.
  // First click on a column sorts descending; clicking the active column
  // toggles direction.
  const toggleHoldingsSort = (ticker: string, key: HoldingsSortKey) => {
    setSortByTicker((prev) => {
      const current = prev[ticker] ?? DEFAULT_HOLDINGS_SORT
      const next: HoldingsSort =
        current.key === key
          ? { key, dir: current.dir === 'desc' ? 'asc' : 'desc' }
          : { key, dir: 'desc' }
      return { ...prev, [ticker]: next }
    })
  }

  const toggle = (ticker: string) => {
    if (expandedTicker === ticker) {
      setExpandedTicker(null)
      return
    }
    setExpandedTicker(ticker)
    const state = holdingsByTicker[ticker]
    if (!state || state.status === 'error') void loadHoldings(ticker)
  }

  const sorted = useMemo(() => {
    if (!themes) return []
    return [...themes].sort((a, b) => {
      const av = a[period]
      const bv = b[period]
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      return bv - av
    })
  }, [themes, period])

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-xl font-semibold">Theme Tracker</h1>
          {updatedAt && (
            <span className="text-xs text-muted-foreground">
              Updated {PT_TIME.format(new Date(updatedAt))} PT
            </span>
          )}
        </div>
        <div className="flex gap-1">
          {(
            [
              { key: 'today', label: 'Today' },
              { key: 'w1', label: '1W' },
              { key: 'm1', label: '1M' },
              { key: 'ytd', label: 'YTD' },
            ] as const
          ).map(({ key, label }) => (
            <button
              key={key}
              onClick={() => setPeriod(key)}
              className={cn(
                'rounded-full border px-3.5 py-1 text-sm transition-colors',
                period === key
                  ? 'border-primary bg-primary font-semibold text-primary-foreground'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && themes == null ? (
        <p className="text-sm text-muted-foreground">
          Couldn&apos;t load theme data. Retrying automatically…
        </p>
      ) : themes == null ? (
        // Before the cache check completes, render nothing rather than the
        // loading text: a warm cache fills the list on the next tick.
        cacheChecked ? (
          <p className="text-sm text-muted-foreground">Loading theme data…</p>
        ) : null
      ) : (
        <div className="grid grid-cols-2 items-start gap-2">
          {sorted.map((theme) => {
            const value = theme[period]
            const positive = value != null && value > 0
            const expanded = expandedTicker === theme.ticker
            const holdingsState = holdingsByTicker[theme.ticker]
            const holdingsSort =
              sortByTicker[theme.ticker] ?? DEFAULT_HOLDINGS_SORT
            const sortedHoldings =
              holdingsState?.status === 'loaded'
                ? sortHoldings(holdingsState.holdings, holdingsSort, period)
                : []
            return (
              <div
                key={theme.ticker}
                className={cn(
                  'rounded-xl border bg-card',
                  // On phones the expanded panel takes the full row (a
                  // half-width column is too narrow for the holdings list);
                  // on md+ screens it stays in its own column so expanding
                  // never displaces the other column or leaves a wide,
                  // mostly-empty full-row panel.
                  expanded && 'col-span-2 md:col-span-1',
                  value == null
                    ? 'border-border'
                    : positive
                      ? 'border-blue-500/60'
                      : 'border-pink-500/50'
                )}
              >
                <button
                  type="button"
                  onClick={() => toggle(theme.ticker)}
                  aria-expanded={expanded}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
                >
                  <span className="flex min-w-0 items-center gap-1">
                    <ChevronDown
                      className={cn(
                        'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
                        expanded && 'rotate-180'
                      )}
                    />
                    <span className="min-w-0 truncate text-sm">
                      {theme.name}
                      <span className="ml-1.5 text-[11px] text-muted-foreground">
                        {theme.ticker}
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn(
                      'shrink-0 text-sm font-bold',
                      value == null
                        ? 'text-muted-foreground'
                        : positive
                          ? 'text-blue-500 dark:text-blue-400'
                          : 'text-pink-500 dark:text-pink-400'
                    )}
                  >
                    {formatPct(value)}
                  </span>
                </button>

                {expanded && (
                  <div className="border-t px-3 py-2.5">
                    {!holdingsState || holdingsState.status === 'loading' ? (
                      <p className="text-xs text-muted-foreground">
                        Loading holdings…
                      </p>
                    ) : holdingsState.status === 'error' ? (
                      <p className="text-xs text-muted-foreground">
                        Holdings unavailable right now.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          Top holdings · {theme.ticker}
                        </p>
                        <div className="flex items-baseline gap-2 text-[11px] uppercase tracking-wide text-muted-foreground">
                          <span className="w-16 shrink-0">Symbol</span>
                          <button
                            type="button"
                            onClick={() =>
                              toggleHoldingsSort(theme.ticker, 'weight')
                            }
                            aria-label="Sort by weight"
                            className="ml-auto shrink-0 uppercase tracking-wide transition-colors hover:text-foreground"
                          >
                            Weight
                            {holdingsSort.key === 'weight' && (
                              <span aria-hidden="true">
                                {holdingsSort.dir === 'desc' ? ' ▼' : ' ▲'}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              toggleHoldingsSort(theme.ticker, 'change')
                            }
                            aria-label="Sort by change for the selected period"
                            className="w-[4.5rem] shrink-0 text-right uppercase tracking-wide transition-colors hover:text-foreground"
                          >
                            {PERIOD_LABELS[period]}
                            {holdingsSort.key === 'change' && (
                              <span aria-hidden="true">
                                {holdingsSort.dir === 'desc' ? ' ▼' : ' ▲'}
                              </span>
                            )}
                          </button>
                        </div>
                        <ul className="space-y-1">
                          {sortedHoldings.map((holding) => (
                            <li key={holding.ticker}>
                              <a
                                href={`https://www.tradingview.com/chart/W0zQq4f4/?symbol=${encodeURIComponent(
                                  holding.ticker
                                )}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="-mx-1 flex items-baseline gap-2 rounded-md px-1 text-sm transition-colors hover:bg-muted"
                              >
                                <span className="w-16 shrink-0 font-medium">
                                  {holding.ticker}
                                </span>
                                <span className="ml-auto shrink-0 tabular-nums">
                                  {holding.weight.toFixed(2)}%
                                </span>
                                <span
                                  className={cn(
                                    'w-[4.5rem] shrink-0 text-right tabular-nums font-medium',
                                    holding[period] == null
                                      ? 'text-muted-foreground'
                                      : holding[period]! > 0
                                        ? 'text-blue-500 dark:text-blue-400'
                                        : 'text-pink-500 dark:text-pink-400'
                                  )}
                                >
                                  {formatPct(holding[period])}
                                </span>
                              </a>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Themes follow Deepvue&apos;s 31-theme classification. Performance and
        holdings are shown via representative ETFs, since Deepvue&apos;s own
        baskets are not public.
      </p>
    </div>
  )
}
