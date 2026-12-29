'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react'
import type { Trade } from '@/types/trade'
import {
  legsNeedingBasisCheck,
  positionsAtClose,
  type LegCloses,
  type SplitEvent,
} from '@/lib/replay'
import { formatShares } from '@/lib/format'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

interface NavRow {
  report_date: string
  total: number
}

interface PriceInfo {
  close: number | null
  closeDate: string | null
}

function shiftDate(dateKey: string, days: number): string {
  const d = new Date(dateKey + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function fmtMoney(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  const sign = v < 0 ? '-' : ''
  return `${sign}$${Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}`
}

function fmtSigned(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return `${v >= 0 ? '+' : '-'}${fmtMoney(Math.abs(v))}`
}

function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return '—'
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}%`
}

function pnlClass(v: number | null | undefined): string {
  if (v == null || v === 0) return ''
  return v > 0 ? 'text-emerald-600' : 'text-red-600'
}

export function ReplayContent({ trades, navData }: { trades: Trade[]; navData: NavRow[] }) {
  const lastNavDate = navData[navData.length - 1]?.report_date ?? new Date().toISOString().slice(0, 10)
  const firstDate = navData[0]?.report_date ?? lastNavDate
  const [date, setDate] = useState(lastNavDate)
  const [playing, setPlaying] = useState(false)
  const [prices, setPrices] = useState<Record<string, PriceInfo>>({})
  const [priceError, setPriceError] = useState(false)
  const playRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const [splits, setSplits] = useState<Record<string, SplitEvent[]>>({})
  const allSymbolsKey = useMemo(
    () => Array.from(new Set(trades.map((t) => t.symbol))).sort().join(','),
    [trades]
  )
  useEffect(() => {
    if (!allSymbolsKey) return
    const ctrl = new AbortController()
    fetch(`/api/market/splits?symbols=${encodeURIComponent(allSymbolsKey)}`, {
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((json) => setSplits(json.splits ?? {}))
      .catch(() => {})
    return () => ctrl.abort()
  }, [allSymbolsKey])

  // Stored legs are on mixed split bases; fetch leg-day closes once so each
  // split-affected leg's basis can be judged (see lib/replay.ts). Until this
  // lands, positions use the today-basis default and then correct in place.
  const [legCloses, setLegCloses] = useState<LegCloses>({})
  const basisLegsKey = useMemo(() => {
    if (Object.keys(splits).length === 0) return ''
    return JSON.stringify(legsNeedingBasisCheck(trades, splits))
  }, [trades, splits])
  useEffect(() => {
    if (!basisLegsKey || basisLegsKey === '[]') return
    const ctrl = new AbortController()
    fetch('/api/market/leg-closes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ legs: JSON.parse(basisLegsKey) }),
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((json) => setLegCloses(json.closes ?? {}))
      .catch(() => {})
    return () => ctrl.abort()
  }, [basisLegsKey])

  const positions = useMemo(
    () => positionsAtClose(trades, date, splits, legCloses),
    [trades, date, splits, legCloses]
  )
  const symbolsKey = positions.map((p) => p.symbol).sort().join(',')

  // NAV on or before the selected date, plus the previous NAV record.
  const { nav, prevNav } = useMemo(() => {
    let idx = -1
    for (let i = 0; i < navData.length; i++) {
      if (navData[i].report_date <= date) idx = i
      else break
    }
    return {
      nav: idx >= 0 ? navData[idx] : null,
      prevNav: idx > 0 ? navData[idx - 1] : null,
    }
  }, [navData, date])

  useEffect(() => {
    if (!symbolsKey) {
      setPrices({})
      return
    }
    const ctrl = new AbortController()
    fetch(`/api/market/replay-prices?symbols=${encodeURIComponent(symbolsKey)}&date=${date}`, {
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((json) => {
        setPrices(json.prices ?? {})
        setPriceError(false)
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setPriceError(true)
      })
    return () => ctrl.abort()
  }, [symbolsKey, date])

  useEffect(() => {
    if (!playing) return
    playRef.current = setInterval(() => {
      setDate((d) => {
        const next = shiftDate(d, 1)
        if (next > lastNavDate) {
          setPlaying(false)
          return d
        }
        return next
      })
    }, 900)
    return () => {
      if (playRef.current) clearInterval(playRef.current)
    }
  }, [playing, lastNavDate])

  const rows = positions
    .map((p) => {
      const info = prices[p.symbol]
      const close = info?.close ?? null
      const marketValue = close != null ? p.shares * close : null
      const unrealized = close != null ? p.shares * (close - p.avgCost) : null
      const unrealizedPct =
        close != null && p.avgCost > 0
          ? ((close - p.avgCost) / p.avgCost) * 100 * Math.sign(p.shares)
          : null
      return { ...p, close, closeDate: info?.closeDate ?? null, marketValue, unrealized, unrealizedPct }
    })
    .sort((a, b) => Math.abs(b.marketValue ?? 0) - Math.abs(a.marketValue ?? 0))

  const pricedMv = rows.reduce((s, r) => s + (r.marketValue ?? 0), 0)
  const missingPrices = rows.filter((r) => r.close == null)
  const cash = nav ? nav.total - pricedMv : null
  const navChange = nav && prevNav ? nav.total - prevNav.total : null
  const navChangePct = nav && prevNav && prevNav.total !== 0 ? (navChange! / prevNav.total) * 100 : null
  const grossExposure = rows.reduce((s, r) => s + Math.abs(r.marketValue ?? 0), 0)

  const btn =
    'inline-flex items-center justify-center rounded-md border px-2 py-1.5 text-sm hover:bg-accent disabled:opacity-40'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold mr-2">Account Replay</h1>
        <button className={btn} aria-label="Previous day" onClick={() => setDate((d) => shiftDate(d, -1))} disabled={date <= firstDate}>
          <ChevronLeft className="size-4" />
        </button>
        <input
          type="date"
          value={date}
          min={firstDate}
          max={lastNavDate}
          onChange={(e) => e.target.value && setDate(e.target.value)}
          className="rounded-md border bg-background px-2 py-1.5 text-sm"
        />
        <button className={btn} aria-label="Next day" onClick={() => setDate((d) => shiftDate(d, 1))} disabled={date >= lastNavDate}>
          <ChevronRight className="size-4" />
        </button>
        <button
          className={btn}
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => {
            if (!playing && date >= lastNavDate) setDate(firstDate)
            setPlaying((p) => !p)
          }}
        >
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          <span className="ml-1">{playing ? 'Pause' : 'Play'}</span>
        </button>
      </div>

      <div className="flex flex-wrap gap-x-8 gap-y-2 rounded-lg border p-4">
        <div>
          <div className="text-xs text-muted-foreground">
            Account NAV{nav && nav.report_date !== date ? ` (${nav.report_date})` : ''}
          </div>
          <div className="text-2xl font-semibold">{fmtMoney(nav?.total)}</div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">
            Day change{prevNav ? ` vs ${prevNav.report_date}` : ''}
          </div>
          <div className={`text-2xl font-semibold ${pnlClass(navChange)}`}>
            {fmtSigned(navChange)} <span className="text-base">({fmtPct(navChangePct)})</span>
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Gross exposure</div>
          <div className="text-2xl font-semibold">
            {fmtMoney(grossExposure)}
            {nav ? <span className="text-base text-muted-foreground"> ({((grossExposure / nav.total) * 100).toFixed(1)}%)</span> : null}
          </div>
        </div>
        <div>
          <div className="text-xs text-muted-foreground">Open positions</div>
          <div className="text-2xl font-semibold">{rows.length}</div>
        </div>
      </div>

      {priceError && (
        <p className="text-sm text-red-600">Price fetch failed — closes shown as — may be stale or missing.</p>
      )}

      <div className="overflow-x-auto rounded-lg border">
        <Table className="min-w-[760px]">
          <TableHeader>
            <TableRow>
              <TableHead>Symbol</TableHead>
              <TableHead>Side</TableHead>
              <TableHead className="text-right">Shares</TableHead>
              <TableHead className="text-right">Avg cost</TableHead>
              <TableHead className="text-right">Close</TableHead>
              <TableHead className="text-right">Market value</TableHead>
              <TableHead className="text-right">Unrealized P&L</TableHead>
              <TableHead className="text-right">% of account</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.symbol}>
                <TableCell className="font-medium">{r.symbol}</TableCell>
                <TableCell className={r.shares >= 0 ? 'text-emerald-600' : 'text-red-600'}>
                  {r.shares >= 0 ? 'Long' : 'Short'}
                </TableCell>
                <TableCell className="text-right">{formatShares(Math.abs(r.shares))}</TableCell>
                <TableCell className="text-right">${r.avgCost.toFixed(2)}</TableCell>
                <TableCell className="text-right">
                  {r.close != null ? `$${r.close.toFixed(2)}` : '—'}
                  {r.closeDate && r.closeDate !== date && (
                    <span className="block text-[11px] text-muted-foreground">{r.closeDate}</span>
                  )}
                </TableCell>
                <TableCell className="text-right">{fmtMoney(r.marketValue)}</TableCell>
                <TableCell className={`text-right ${pnlClass(r.unrealized)}`}>
                  {fmtSigned(r.unrealized)}
                  {r.unrealizedPct != null && (
                    <span className="block text-[11px]">{fmtPct(r.unrealizedPct)}</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {nav && r.marketValue != null ? `${((r.marketValue / nav.total) * 100).toFixed(1)}%` : '—'}
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableCell className="font-medium">Cash</TableCell>
              <TableCell />
              <TableCell />
              <TableCell />
              <TableCell />
              <TableCell className="text-right">{fmtMoney(cash)}</TableCell>
              <TableCell />
              <TableCell className="text-right">
                {nav && cash != null ? `${((cash / nav.total) * 100).toFixed(1)}%` : '—'}
              </TableCell>
            </TableRow>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="text-center text-muted-foreground">
                  No open stock positions at this close.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <p className="text-xs text-muted-foreground">
        Snapshot at the close of {date}, rebuilt from execution legs. Shares, cost and close are on
        that day's basis (splits restated, so a pre-split date shows pre-split shares and price).
        Short market value is negative,
        so positions + cash sum to NAV. Cash is the residual (NAV − stock market value) and absorbs
        anything not shown here — options, interest, dividends, fees — so it is not pure settled cash.
        {missingPrices.length > 0 &&
          ` No close found for ${missingPrices.map((r) => r.symbol).join(', ')}; those rows are excluded from the cash residual.`}
      </p>
    </div>
  )
}
