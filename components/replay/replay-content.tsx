'use client'

import { useEffect, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Trade } from '@/types/trade'
import {
  legIsAsTraded,
  legsNeedingBasisCheck,
  positionsAtClose,
  splitFactorAfter,
  type LegCloses,
  type SplitEvent,
} from '@/lib/replay'
import { formatShares } from '@/lib/format'
import { isTradingDay } from '@/lib/market-hours'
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
  prevClose: number | null
  prevCloseDate: string | null
  dayChangePct: number | null
}

/**
 * Select whose menu always opens downward. Native <select> menus open
 * upward near the top of the viewport on some platforms, hiding options.
 */
function DownSelect({
  label,
  value,
  options,
  onPick,
}: {
  label: string
  value: number
  options: Array<{ value: number; text: string }>
  onPick: (v: number) => void
}) {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)
  return (
    <span className="relative inline-block">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        className="rounded-md border bg-background px-2 py-1.5 text-sm hover:bg-accent"
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      >
        {current?.text ?? value} ▾
      </button>
      {open && (
        <span className="absolute left-0 top-full z-50 mt-1 block max-h-64 min-w-full overflow-y-auto rounded-md border bg-background py-1 shadow-md">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              className={`block w-full whitespace-nowrap px-3 py-1 text-left text-sm hover:bg-accent ${
                o.value === value ? 'font-semibold' : ''
              }`}
              onMouseDown={(e) => {
                e.preventDefault()
                onPick(o.value)
                setOpen(false)
              }}
            >
              {o.text}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

function weekdayLabel(dateKey: string): string {
  const d = new Date(dateKey + 'T12:00:00Z')
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()]
}

function shiftDate(dateKey: string, days: number): string {
  const d = new Date(dateKey + 'T12:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** Step to the next/previous NYSE trading day, skipping weekends/holidays. */
function shiftTradingDay(dateKey: string, dir: 1 | -1): string {
  let next = shiftDate(dateKey, dir)
  while (!isTradingDay(next)) next = shiftDate(next, dir)
  return next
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

/** PT timestamp to the minute: 2026-12-30 12:41. */
function fmtOpenTime(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso))
  const v = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${v('year')}-${v('month')}-${v('day')} ${v('hour')}:${v('minute')}`
}

/** Trading-day (ET) date key for an ISO timestamp. */
function etDateKey(iso: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso))
}

/**
 * No exit-reason is stored, so infer: exit at or through the recorded stop
 * (current stop first, else initial) counts as a stop-out; anything else is
 * a manual close. A gap through the stop still counts as Stop.
 */
function exitKind(t: Trade): 'Stop' | 'Manual' {
  const stop = t.currentStopLoss ?? t.stopLoss
  if (stop == null || t.exitPrice == null || !t.side) return 'Manual'
  const tol = Math.max(stop * 0.002, 0.03)
  if (t.side === 'long') return t.exitPrice <= stop + tol ? 'Stop' : 'Manual'
  return t.exitPrice >= stop - tol ? 'Stop' : 'Manual'
}

function pnlClass(v: number | null | undefined): string {
  if (v == null || v === 0) return ''
  return v > 0 ? 'text-emerald-600' : 'text-red-600'
}

export function ReplayContent({ trades, navData }: { trades: Trade[]; navData: NavRow[] }) {
  const lastNavRecord = navData[navData.length - 1]?.report_date ?? new Date().toISOString().slice(0, 10)
  // Allow selecting up to today even before the first NAV record of a new
  // year lands (e.g. Jan 1-3, last NAV is Dec 31) — positions replay from
  // legs, NAV just carries the latest record.
  const todayEt = etDateKey(new Date().toISOString())
  const lastNavDate = lastNavRecord < todayEt ? todayEt : lastNavRecord
  // NAV history starts 2025-12-31 (the starting-equity record); replay
  // itself starts 2026-01-01, so clamp the floor there.
  const firstNavDate = navData[0]?.report_date ?? lastNavDate
  const firstDate = firstNavDate < '2026-01-01' ? '2026-01-01' : firstNavDate
  const [date, setDate] = useState(lastNavRecord)
  const [prices, setPrices] = useState<Record<string, PriceInfo>>({})
  const [priceError, setPriceError] = useState(false)
  const [showClosed, setShowClosed] = useState(false)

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


  const rows = positions
    .map((p) => {
      const info = prices[p.symbol]
      // Positions are on today's post-split basis; the fetched close is the
      // as-traded close that day, so restate it the same way.
      const close =
        info?.close != null ? info.close / splitFactorAfter(p.symbol, date, splits) : null
      const marketValue = close != null ? p.shares * close : null
      const unrealized = close != null ? p.shares * (close - p.avgCost) : null
      const unrealizedPct =
        close != null && p.avgCost > 0
          ? ((close - p.avgCost) / p.avgCost) * 100 * Math.sign(p.shares)
          : null
      return {
        ...p,
        close,
        closeDate: info?.closeDate ?? null,
        dayChangePct: info?.dayChangePct ?? null,
        marketValue,
        unrealized,
        unrealizedPct,
      }
    })
    // Oldest open first, newest at the bottom.
    .sort((a, b) => a.openTime.localeCompare(b.openTime))

  const pricedMv = rows.reduce((s, r) => s + (r.marketValue ?? 0), 0)
  const cash = nav ? nav.total - pricedMv : null
  const navChange = nav && prevNav ? nav.total - prevNav.total : null
  const navChangePct = nav && prevNav && prevNav.total !== 0 ? (navChange! / prevNav.total) * 100 : null

  const closedToday = useMemo(
    () =>
      trades
        .filter((t) => t.exitTime && etDateKey(t.exitTime) === date)
        .sort((a, b) => (a.exitTime ?? '').localeCompare(b.exitTime ?? '')),
    [trades, date]
  )
  const closedPnl = closedToday.reduce((s, t) => s + (t.pnl ?? 0), 0)

  // Closed-trade rows on today's post-split basis, like the positions above:
  // an as-traded entry (judged by entry price vs entry-day close) scales
  // shares up and entry/exit/stop prices down by the splits after entry.
  const closedScale = (t: Trade): number => {
    if (!t.entryTime || t.entryPrice == null) return 1
    const entryDate = etDateKey(t.entryTime)
    return legIsAsTraded(t.symbol, entryDate, t.entryPrice, splits, legCloses)
      ? splitFactorAfter(t.symbol, entryDate, splits)
      : 1
  }

  const btn =
    'inline-flex items-center justify-center rounded-md border px-2 py-1.5 text-sm hover:bg-accent disabled:opacity-40'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-semibold mr-2">Account Replay</h1>
        <button className={btn} aria-label="Previous day" onClick={() => setDate((d) => { const n = shiftTradingDay(d, -1); return n < firstDate ? firstDate : n })} disabled={date <= firstDate}>
          <ChevronLeft className="size-4" />
        </button>
        {(() => {
          // Native date inputs list years before `min` (e.g. 2022) in the
          // picker; use bounded selects so only years with data appear.
          const [y, m, d] = date.split('-').map(Number)
          const firstYear = Number(firstDate.slice(0, 4))
          const lastYear = Number(lastNavDate.slice(0, 4))
          const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
          const pick = (yy: number, mm: number, dd: number) => {
            const dim = new Date(Date.UTC(yy, mm, 0)).getUTCDate()
            const next = `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(dd, dim)).padStart(2, '0')}`
            setDate(next < firstDate ? firstDate : next > lastNavDate ? lastNavDate : next)
          }
          const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
          return (
            <>
              <DownSelect
                label="Year"
                value={y}
                options={Array.from({ length: lastYear - firstYear + 1 }, (_, i) => ({
                  value: firstYear + i,
                  text: String(firstYear + i),
                }))}
                onPick={(yy) => pick(yy, m, d)}
              />
              <DownSelect
                label="Month"
                value={m}
                options={months.map((name, i) => ({ value: i + 1, text: name }))}
                onPick={(mm) => pick(y, mm, d)}
              />
              <DownSelect
                label="Day"
                value={d}
                options={Array.from({ length: daysInMonth }, (_, i) => ({
                  value: i + 1,
                  text: String(i + 1),
                }))}
                onPick={(dd) => pick(y, m, dd)}
              />
            </>
          )
        })()}
        <button className={btn} aria-label="Next day" onClick={() => setDate((d) => { const n = shiftTradingDay(d, 1); return n > lastNavDate ? lastNavDate : n })} disabled={date >= lastNavDate}>
          <ChevronRight className="size-4" />
        </button>
        <span className="text-sm text-muted-foreground">{weekdayLabel(date)}</span>
      </div>

      <div className="flex flex-wrap gap-x-8 gap-y-2 rounded-lg border p-4">
        <div>
          <div className="text-xs text-muted-foreground">
            Day change{prevNav ? ` vs ${prevNav.report_date}` : ''}
          </div>
          <div className={`text-2xl font-semibold ${pnlClass(navChange)}`}>
            {fmtSigned(navChange)} <span className="text-base">({fmtPct(navChangePct)})</span>
          </div>
        </div>
      </div>

      {priceError && (
        <p className="text-sm text-red-600">Price fetch failed — closes shown as — may be stale or missing.</p>
      )}

      <div className="overflow-x-auto rounded-lg border">
        <Table className="min-w-[980px]">
          <TableHeader>
            <TableRow>
              <TableHead>Symbol</TableHead>
              <TableHead>Opened (PT)</TableHead>
              <TableHead>Side</TableHead>
              <TableHead className="text-right">Shares</TableHead>
              <TableHead className="text-right">Avg cost</TableHead>
              <TableHead className="text-right">Close</TableHead>
              <TableHead className="text-right">Day %</TableHead>
              <TableHead className="text-right">Market value</TableHead>
              <TableHead className="text-right">Unrealized P&L</TableHead>
              <TableHead className="text-right">% of account</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow
                key={r.symbol}
                className={
                  etDateKey(r.openTime) === date
                    ? r.shares >= 0
                      ? 'bg-emerald-100/70 dark:bg-emerald-400/10'
                      : 'bg-red-100/70 dark:bg-red-400/10'
                    : undefined
                }
              >
                <TableCell className="font-medium">{r.symbol}</TableCell>
                <TableCell className="whitespace-nowrap">{fmtOpenTime(r.openTime)}</TableCell>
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
                <TableCell className={`text-right ${pnlClass(r.dayChangePct)}`}>
                  {fmtPct(r.dayChangePct)}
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
              <TableCell />
              <TableCell />
              <TableCell className="text-right">{fmtMoney(cash)}</TableCell>
              <TableCell />
              <TableCell className="text-right">
                {nav && cash != null ? `${((cash / nav.total) * 100).toFixed(1)}%` : '—'}
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell colSpan={10} className="p-0">
                <button
                  type="button"
                  onClick={() => setShowClosed((v) => !v)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium hover:bg-accent"
                  aria-expanded={showClosed}
                >
                  <span className="inline-flex size-5 items-center justify-center rounded border text-base leading-none">
                    {showClosed ? '−' : '+'}
                  </span>
                  Closed trades ({closedToday.length})
                  <span className={pnlClass(closedPnl)}>{fmtSigned(closedPnl)}</span>
                </button>
              </TableCell>
            </TableRow>
            {showClosed && (
              <TableRow>
                <TableCell colSpan={10} className="p-2">
            <div className="overflow-x-auto rounded-lg border">
              <Table className="min-w-[980px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>Symbol</TableHead>
                    <TableHead>Opened (PT)</TableHead>
                    <TableHead>Closed (PT)</TableHead>
                    <TableHead>Side</TableHead>
                    <TableHead>Exit</TableHead>
                    <TableHead className="text-right">Shares</TableHead>
                    <TableHead className="text-right">Entry</TableHead>
                    <TableHead className="text-right">Exit price</TableHead>
                    <TableHead className="text-right">Stop loss</TableHead>
                    <TableHead className="text-right">P&L</TableHead>
                    <TableHead className="text-right">R</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {closedToday.map((t) => { const cs = closedScale(t); return (
                    <TableRow key={t.id}>
                      <TableCell className="font-medium">{t.symbol}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {t.entryTime ? fmtOpenTime(t.entryTime) : '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {t.exitTime ? fmtOpenTime(t.exitTime) : '—'}
                      </TableCell>
                      <TableCell className={t.side === 'long' ? 'text-emerald-600' : 'text-red-600'}>
                        {t.side === 'long' ? 'Long' : 'Short'}
                      </TableCell>
                      <TableCell>{exitKind(t)}</TableCell>
                      <TableCell className="text-right">
                        {t.shares != null ? formatShares(Math.abs(t.shares) * cs) : '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {t.entryPrice != null ? `$${(t.entryPrice / cs).toFixed(2)}` : '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {t.exitPrice != null ? `$${(t.exitPrice / cs).toFixed(2)}` : '—'}
                      </TableCell>
                      <TableCell className="text-right">
                        {(t.currentStopLoss ?? t.stopLoss) != null
                          ? `$${((t.currentStopLoss ?? t.stopLoss)! / cs).toFixed(2)}`
                          : '—'}
                      </TableCell>
                      <TableCell className={`text-right ${pnlClass(t.pnl)}`}>
                        {fmtSigned(t.pnl)}
                        {t.pnlPct != null && (
                          <span className="block text-[11px]">{fmtPct(t.pnlPct)}</span>
                        )}
                      </TableCell>
                      <TableCell className={`text-right ${pnlClass(t.rMultiple)}`}>
                        {t.rMultiple != null ? `${t.rMultiple >= 0 ? '+' : ''}${t.rMultiple.toFixed(2)}R` : '—'}
                      </TableCell>
                    </TableRow>
                  )})}
                  {closedToday.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={11} className="text-center text-muted-foreground">
                        No trades closed on this day.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
                </TableCell>
              </TableRow>
            )}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={10} className="text-center text-muted-foreground">
                  No open stock positions at this close.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

    </div>
  )
}
