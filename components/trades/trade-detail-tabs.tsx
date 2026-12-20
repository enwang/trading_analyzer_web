'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Info } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { LocalTime } from '@/components/ui/local-time'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TradeAiAnalyzer } from '@/components/trades/trade-ai-analyzer'
import { mergeExecutionLegs } from '@/lib/execution-legs'
import {
  initialRiskFromStopLoss,
  suggestedStopLossFromRisk,
  usesStopLossFirstSizing,
} from '@/lib/market/stop-loss'
import { markTradesDataStale, riskSharesForTrade } from '@/lib/trades'
import { formatShares } from '@/lib/format'
import type { ExecutionLeg } from '@/types/trade'

type Side = 'long' | 'short' | null

interface Props {
  tradeId: string
  symbol: string
  side: Side
  shares: number | null
  entryTime: string | null
  exitTime: string | null
  entryPrice: number | null
  exitPrice: number | null
  pnl: number | null
  pnlPct: number | null
  holdTimeMin: number | null
  needsReview: boolean
  setupTag: string
  notes: string
  source: string
  initialStopLoss: number | null
  currentStopLoss?: number | null
  initialRMultiple: number | null
  initialRiskAmount: number | null
  initialMfe: number | null
  initialMae: number | null
  executionLegs: ExecutionLeg[] | null
}

// ── helpers ──────────────────────────────────────────────────────────────────

function fmtMoney(n: number | null) {
  if (n == null) return '—'
  const abs = Math.abs(n)
  return `${n < 0 ? '-' : ''}$${abs.toFixed(2)}`
}

function fmtMoneyGrouped(n: number | null) {
  if (n == null) return '—'
  return `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function fmtPct(n: number | null) {
  if (n == null) return '—'
  return `${(n * 100).toFixed(2)}%`
}

function formatMfeMaeTimestamp(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function computeRiskPerShare(side: Side, entry: number, stop: number) {
  if (side === 'long') return entry - stop
  if (side === 'short') return stop - entry
  return null
}

function computeR(side: Side, entry: number, exit: number, stop: number) {
  const rps = computeRiskPerShare(side, entry, stop)
  if (rps == null || rps <= 0) return null
  return (side === 'long' ? exit - entry : entry - exit) / rps
}

function openingAction(side: Side): 'BUY' | 'SELL' | null {
  if (side === 'long') return 'BUY'
  if (side === 'short') return 'SELL'
  return null
}

function signedQty(action: 'BUY' | 'SELL', shares: number) {
  return action === 'SELL' ? -shares : shares
}

function perFillGrossPnl(leg: ExecutionLeg, side: Side, entryPrice: number | null) {
  if (!side || entryPrice == null) return null
  const oa = openingAction(side)
  if (!oa) return null
  if (leg.action === oa) return 0
  if (side === 'long') return (leg.price - entryPrice) * leg.shares
  return (entryPrice - leg.price) * leg.shares
}

function InfoTooltip({ text }: { text: string }) {
  return (
    <span className="group relative ml-1 inline-flex items-center">
      <Info className="h-3 w-3 cursor-help text-muted-foreground/60" />
      <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-1.5 w-56 -translate-y-1/2 rounded-md bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md opacity-0 transition-opacity group-hover:opacity-100">
        {text}
      </span>
    </span>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2 border-b py-1.5 last:border-b-0">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span className="text-right text-xs font-medium">{children}</span>
    </div>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="mb-2 mt-4 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{children}</div>
}

// ── main component ────────────────────────────────────────────────────────────

export function TradeDetailTabs(props: Props) {
  const {
    tradeId, symbol, side, shares, entryTime, exitTime,
    entryPrice, exitPrice, pnl, pnlPct, holdTimeMin,
    needsReview, setupTag, notes, source,
    initialStopLoss, currentStopLoss, initialRMultiple, initialRiskAmount,
    initialMfe, initialMae, executionLegs,
  } = props
  const router = useRouter()

  // ── review state ──────────────────────────────────────────────────────────
  const [markedForReview, setMarkedForReview] = useState(needsReview)
  const [reviewError, setReviewError] = useState<string | null>(null)

  async function toggleReview() {
    const next = !markedForReview
    setMarkedForReview(next)
    setReviewError(null)
    try {
      const res = await fetch(`/api/trades/${tradeId}/journal`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setupTag, notes, needsReview: next }),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        setReviewError(json.error ?? 'Failed to save')
        setMarkedForReview(!next)
      }
    } catch {
      setReviewError('Failed to save')
      setMarkedForReview(!next)
    }
  }

  // ── risk / stop-loss state ────────────────────────────────────────────────
  const riskShares = useMemo(
    () => riskSharesForTrade({ side, shares, exitTime, outcome: null, executionLegs }),
    [side, shares, exitTime, executionLegs]
  )
  const stopLossFirst = usesStopLossFirstSizing(entryTime)
  const [initialRiskInput, setInitialRiskInput] = useState(
    () => initialRiskAmount?.toFixed(2) ?? ''
  )
  const [stopLossInput, setStopLossInput] = useState(
    () => initialStopLoss?.toFixed(2) ?? ''
  )
  // Current SL (open trades) inherits the initial stop until set on its own.
  const [currentStopInput, setCurrentStopInput] = useState(
    () => (currentStopLoss ?? initialStopLoss)?.toFixed(2) ?? ''
  )
  const currentStopTouchedRef = useRef(false)
  const [savedR, setSavedR] = useState<number | null>(initialRMultiple)
  const [riskError, setRiskError] = useState<string | null>(null)
  const [lastSavedKey, setLastSavedKey] = useState(
    JSON.stringify({ stopLoss: initialStopLoss, rMultiple: initialRMultiple })
  )
  const riskInputTouchedRef = useRef(false)
  const pendingRiskSaveRef = useRef<{
    stopLoss: number
    rMultiple: number | null
    initialRiskAmount: number | null
  } | null>(null)

  useEffect(() => {
    if (currentStopLoss == null && !currentStopTouchedRef.current) {
      setCurrentStopInput(stopLossInput)
    }
  }, [stopLossInput, currentStopLoss])

  async function saveCurrentStop(value: string) {
    const n = value.trim() === '' ? null : Number(value)
    if (n != null && (!Number.isFinite(n) || n <= 0)) return
    try {
      const res = await fetch(`/api/trades/${tradeId}/risk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stopLoss: initialStopLoss, currentStopLoss: n, rMultiple: initialRMultiple, stopLossLocked: initialStopLoss != null, initialRiskAmount }),
      })
      if (!res.ok) { const j = await res.json().catch(() => ({})); setRiskError(j.error ?? 'Failed to save Current SL'); return }
      markTradesDataStale(); router.refresh()
    } catch { setRiskError('Failed to save Current SL') }
  }

  const parsedInitialRisk = useMemo(() => {
    const n = Number(initialRiskInput.trim())
    return Number.isFinite(n) && n > 0 ? n : null
  }, [initialRiskInput])

  const stopLoss = useMemo(
    () => {
      if (stopLossFirst) {
        const n = Number(stopLossInput.trim())
        return Number.isFinite(n) && n > 0 ? n : null
      }
      return parsedInitialRisk == null ? null : suggestedStopLossFromRisk(side, entryPrice, riskShares, parsedInitialRisk)
    },
    [side, entryPrice, riskShares, parsedInitialRisk, stopLossFirst, stopLossInput]
  )

  const calculatedInitialRisk = useMemo(
    () => stopLoss == null ? null : initialRiskFromStopLoss(side, entryPrice, riskShares, stopLoss),
    [side, entryPrice, riskShares, stopLoss]
  )

  const initialRiskPct = useMemo(() => {
    if (!side || entryPrice == null || stopLoss == null || entryPrice === 0) return null
    const rps = computeRiskPerShare(side, entryPrice, stopLoss)
    if (rps == null || rps <= 0) return null
    return Math.abs((rps / entryPrice) * 100)
  }, [side, entryPrice, stopLoss])

  const liveR = useMemo(
    () => (!side || entryPrice == null || exitPrice == null || stopLoss == null ? null : computeR(side, entryPrice, exitPrice, stopLoss)),
    [side, entryPrice, exitPrice, stopLoss]
  )

  async function saveRisk(nextStopLoss: number | null, nextR: number | null, nextInitialRisk?: number | null) {
    setRiskError(null)
    try {
      const res = await fetch(`/api/trades/${tradeId}/risk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stopLoss: nextStopLoss,
          rMultiple: nextR,
          ...(nextInitialRisk !== undefined ? { initialRiskAmount: nextInitialRisk } : {}),
        }),
      })
      const json = await res.json()
      if (!res.ok) { setRiskError(json.error ?? 'Failed to save risk'); return }
      setSavedR(nextR)
      setLastSavedKey(JSON.stringify({ stopLoss: nextStopLoss, rMultiple: nextR }))
      markTradesDataStale()
      // The header stop and the chart stop line render from server props, and
      // the router cache (staleTimes.dynamic = 180s) would otherwise keep
      // serving this page's pre-save snapshot when the user navigates away
      // and back — making a saved stop look lost. Refreshing now updates the
      // props in place and invalidates the cached copy.
      router.refresh()
    } catch {
      setRiskError('Failed to save risk')
    }
  }

  useEffect(() => {
    if (stopLoss == null) {
      setRiskError(null)
      return
    }
    // A stop on the wrong side of the entry has no calculable initial risk
    // and the server rejects the save; explain here instead of letting the
    // value silently disappear.
    if (stopLossFirst && calculatedInitialRisk == null) {
      setRiskError(
        side === 'short'
          ? 'Stop loss must be above the entry price for a short trade.'
          : 'Stop loss must be below the entry price for a long trade.'
      )
      return
    }
    if (!stopLossFirst && initialRiskAmount == null && initialStopLoss == null && !riskInputTouchedRef.current) return
    const currentKey = JSON.stringify({ stopLoss, rMultiple: liveR })
    if (currentKey === lastSavedKey) return
    const nextInitialRisk = stopLossFirst ? calculatedInitialRisk : parsedInitialRisk
    setRiskError(null)
    const timer = setTimeout(() => {
      pendingRiskSaveRef.current = null
      void saveRisk(stopLoss, liveR, nextInitialRisk)
    }, 700)
    return () => clearTimeout(timer)
  }, [stopLoss, liveR, lastSavedKey, parsedInitialRisk, stopLossFirst, calculatedInitialRisk, side])

  // Track the latest unsaved risk values after every render so they can be
  // flushed on unmount even if the debounced effect has not run yet.
  useEffect(() => {
    if (
      stopLoss == null ||
      (stopLossFirst && calculatedInitialRisk == null) ||
      (!stopLossFirst && initialRiskAmount == null && initialStopLoss == null && !riskInputTouchedRef.current) ||
      JSON.stringify({ stopLoss, rMultiple: liveR }) === lastSavedKey
    ) {
      pendingRiskSaveRef.current = null
      return
    }
    pendingRiskSaveRef.current = {
      stopLoss,
      rMultiple: liveR,
      initialRiskAmount: stopLossFirst ? calculatedInitialRisk : parsedInitialRisk,
    }
  })

  // Navigating away inside the 700ms autosave window used to drop the save
  // entirely (the cleanup cleared the timer). Flush it on unmount instead.
  useEffect(() => {
    return () => {
      const pending = pendingRiskSaveRef.current
      if (!pending) return
      pendingRiskSaveRef.current = null
      markTradesDataStale()
      void fetch(`/api/trades/${tradeId}/risk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          stopLoss: pending.stopLoss,
          rMultiple: pending.rMultiple,
          initialRiskAmount: pending.initialRiskAmount,
        }),
      }).catch(() => {})
    }
  }, [tradeId])

  // ── MFE / MAE state ───────────────────────────────────────────────────────
  const [mfe, setMfe] = useState<number | null>(initialMfe)
  const [mae, setMae] = useState<number | null>(initialMae)
  const [mfePct, setMfePct] = useState<number | null>(null)
  const [maePct, setMaePct] = useState<number | null>(null)
  const [mfeMaeDebug, setMfeMaeDebug] = useState<{ maxHigh: number; minLow: number; interval: string; maxHighTime: string; minLowTime: string } | null>(null)
  const [mfeMaeLoading, setMfeMaeLoading] = useState(false)

  // Opening shares = sum of all opening-direction legs; falls back to trade shares.
  // MFE/MAE must use the initial full position, not a partial-exit lot's shares.
  const openingShares = useMemo(() => {
    if (!executionLegs || executionLegs.length === 0 || !side) return shares
    const openingAction = side === 'long' ? 'BUY' : 'SELL'
    const total = executionLegs.filter(l => l.action === openingAction).reduce((s, l) => s + l.shares, 0)
    return total > 0 ? total : shares
  }, [executionLegs, side, shares])

  useEffect(() => {
    if (!entryTime || !side || entryPrice == null || openingShares == null) return
    let canceled = false
    async function fetchMfeMae() {
      setMfeMaeLoading(true)
      try {
        const effectiveExit = exitTime ?? new Date().toISOString()
        const params = new URLSearchParams({ symbol, entryTime: entryTime!, exitTime: effectiveExit, side: side!, entryPrice: String(entryPrice), shares: String(openingShares) })
        if (exitPrice != null) params.set('exitPrice', String(exitPrice))
        const res = await fetch(`/api/market/mfe-mae?${params}`)
        if (canceled || !res.ok) return
        const json = await res.json() as { mfe: number; mae: number; mfePct: number; maePct: number; maxHigh: number; minLow: number; interval: string; maxHighTime: string; minLowTime: string }
        if (canceled) return
        setMfe(json.mfe); setMae(json.mae); setMfePct(json.mfePct); setMaePct(json.maePct)
        setMfeMaeDebug({ maxHigh: json.maxHigh, minLow: json.minLow, interval: json.interval, maxHighTime: json.maxHighTime, minLowTime: json.minLowTime })
        if (json.mfe !== initialMfe || json.mae !== initialMae) {
          await fetch(`/api/trades/${tradeId}/mfe-mae`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mfe: json.mfe, mae: json.mae }) })
        }
      } catch { /* non-critical */ } finally { if (!canceled) setMfeMaeLoading(false) }
    }
    void fetchMfeMae()
    return () => { canceled = true }
  }, [tradeId, symbol, entryTime, side, entryPrice, openingShares])

  // ── open-trade live R ─────────────────────────────────────────────────────
  const [openTradeR, setOpenTradeR] = useState<number | null>(null)

  useEffect(() => {
    if (exitTime != null) return
    const riskAmount = stopLossFirst ? calculatedInitialRisk : parsedInitialRisk
    if (!side || entryPrice == null || riskAmount == null || riskAmount <= 0) return
    const liveRiskAmount = riskAmount
    const absShares = Math.abs(shares ?? 0)
    if (absShares === 0) return
    let canceled = false
    async function fetchR() {
      const res = await fetch(`/api/market/quotes?symbols=${encodeURIComponent(symbol)}`)
      if (canceled || !res.ok) return
      const json = await res.json() as { quotes: Record<string, number | null> }
      const price = json.quotes?.[symbol.trim().toUpperCase()] ?? null
      if (price == null || canceled) return
      const unrealized = side === 'long' ? (price - entryPrice!) * absShares : (entryPrice! - price) * absShares
      const r = ((pnl ?? 0) + unrealized) / liveRiskAmount
      if (Number.isFinite(r)) setOpenTradeR(r)
    }
    void fetchR()
    return () => { canceled = true }
  }, [exitTime, symbol, side, entryPrice, shares, pnl, parsedInitialRisk, stopLossFirst, calculatedInitialRisk])

  // ── derived display values ────────────────────────────────────────────────
  const displayR = exitTime == null
    ? ((openTradeR ?? savedR) != null ? (openTradeR ?? savedR)!.toFixed(2) : '—')
    : (savedR != null ? savedR.toFixed(2) : '—')

  const captureDisplay = mfe != null && pnl != null && mfe > 0
    ? `${((pnl / mfe) * 100).toFixed(1)}%`
    : null

  // MFE in R: the same initial-risk denominator the R Multiple uses.
  const riskAmountForR = stopLossFirst ? calculatedInitialRisk : parsedInitialRisk
  const mfeR =
    mfe != null && riskAmountForR != null && riskAmountForR > 0
      ? mfe / riskAmountForR
      : null

  // Entry market value: initial (opening) shares × entry price, always
  // positive for both long and short.
  const entryMarketValue =
    riskShares != null && entryPrice != null
      ? Math.abs(riskShares) * entryPrice
      : null

  const mergedLegs = mergeExecutionLegs(executionLegs)

  // ── render ────────────────────────────────────────────────────────────────
  return (
    <Tabs defaultValue="trade" className="w-full">
      <TabsList className="grid w-full grid-cols-2">
        <TabsTrigger value="trade">Trade</TabsTrigger>
        <TabsTrigger value="ai">AI Analyze</TabsTrigger>
      </TabsList>

      <TabsContent value="trade">
        <Card>
          <CardContent className="p-4">

            {/* Header: P&L + revisit button */}
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className={`text-xl font-bold ${pnl != null ? (pnl >= 0 ? 'text-emerald-600' : 'text-red-600') : ''}`}>
                  {fmtMoney(pnl)}
                </div>
                <div className={`text-xs ${pnlPct != null ? (pnlPct >= 0 ? 'text-emerald-600' : 'text-red-600') : 'text-muted-foreground'}`}>
                  {fmtPct(pnlPct)}
                </div>
              </div>
              <Button
                type="button"
                variant={markedForReview ? 'default' : 'outline'}
                size="sm"
                onClick={() => { void toggleReview() }}
              >
                {markedForReview ? 'Marked for revisit' : 'Mark for revisit'}
              </Button>
            </div>
            {reviewError && <div className="mt-1 text-xs text-red-700">{reviewError}</div>}

            {/* Risk */}
            <SectionTitle>Risk</SectionTitle>
            <div className="rounded-md border px-3 py-2">
              <div className="mb-2 flex items-center gap-2">
                <span className="shrink-0 text-xs text-muted-foreground">
                  {stopLossFirst ? 'Stop Loss' : 'Initial Risk'}
                </span>
                {stopLossFirst ? (
                  <Input
                    type="number"
                    step="0.01"
                    value={stopLossInput}
                    onChange={(e) => {
                      riskInputTouchedRef.current = true
                      setStopLossInput(e.target.value)
                    }}
                    className="h-7 w-24 text-xs [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                ) : (
                  <Input
                    type="number"
                    step="0.01"
                    value={initialRiskInput}
                    onChange={(e) => {
                      riskInputTouchedRef.current = true
                      setInitialRiskInput(e.target.value)
                    }}
                    className="h-7 w-24 text-xs"
                  />
                )}
                <span className="ml-auto text-xs text-muted-foreground">
                  {initialRiskPct != null ? `${initialRiskPct.toFixed(2)}%` : '—'}
                </span>
              </div>
              {riskError && <div className="mb-1 text-xs text-red-700">{riskError}</div>}

              {stopLossFirst && (
                <div className="border-t py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">Initial Risk</span>
                    <Input
                      value={calculatedInitialRisk != null ? calculatedInitialRisk.toFixed(2) : ''}
                      readOnly
                      tabIndex={-1}
                      className="h-7 w-24 bg-muted/30 text-right text-xs text-muted-foreground"
                      aria-label="Calculated initial risk"
                    />
                  </div>
                  <div className="mt-1 flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">Shares</span>
                    <span className="text-xs font-medium">{formatShares(riskShares == null ? null : Math.abs(riskShares))}</span>
                  </div>
                </div>
              )}

              <div className="border-t py-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">Market Value</span>
                  <span className="text-xs font-medium">{fmtMoneyGrouped(entryMarketValue)}</span>
                </div>
              </div>

              {exitTime == null && (
                <div className="border-t py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">Current SL</span>
                    <Input
                      type="number" step="0.01" value={currentStopInput}
                      onChange={(e) => { currentStopTouchedRef.current = true; setCurrentStopInput(e.target.value) }}
                      onBlur={(e) => void saveCurrentStop(e.currentTarget.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                      className="h-7 w-24 text-right text-xs [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      placeholder="0.00" inputMode="decimal"
                    />
                  </div>
                </div>
              )}

              <div className="border-t pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">R Multiple</span>
                  <span className="text-xs font-medium">{displayR}</span>
                </div>
              </div>

              {/* MFE row */}
              <div className="border-t pt-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center text-xs text-muted-foreground">
                    MFE<InfoTooltip text="Maximum Favorable Excursion — largest unrealized gain from entry to exit." />
                  </span>
                  <span className="text-xs font-medium text-emerald-600">
                    {mfeMaeLoading ? '…' : mfe != null ? `$${mfe.toFixed(2)}${mfePct != null ? ` (${(mfePct * 100).toFixed(1)}%)` : ''}${mfeR != null ? ` · ${mfeR.toFixed(2)}R` : ''}` : '—'}
                  </span>
                </div>
                {mfeMaeDebug && entryPrice != null && (
                  <div className="mt-0.5 text-right text-[10px] text-muted-foreground/60">
                    peak {mfeMaeDebug.maxHigh.toFixed(2)} @ {formatMfeMaeTimestamp(mfeMaeDebug.maxHighTime)} · {mfeMaeDebug.interval}
                  </div>
                )}
              </div>

              {/* MAE row */}
              <div className="border-t pt-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center text-xs text-muted-foreground">
                    MAE<InfoTooltip text="Maximum Adverse Excursion — largest unrealized loss from entry to exit." />
                  </span>
                  <span className="text-xs font-medium text-red-600">
                    {mfeMaeLoading ? '…' : mae != null ? `$${mae.toFixed(2)}${maePct != null ? ` (${(maePct * 100).toFixed(1)}%)` : ''}` : '—'}
                  </span>
                </div>
                {mfeMaeDebug && entryPrice != null && (
                  <div className="mt-0.5 text-right text-[10px] text-muted-foreground/60">
                    trough {mfeMaeDebug.minLow.toFixed(2)} @ {formatMfeMaeTimestamp(mfeMaeDebug.minLowTime)} · {mfeMaeDebug.interval}
                  </div>
                )}
              </div>

              {captureDisplay != null && (
                <div className="border-t pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-muted-foreground">Capture</span>
                    <span className="text-xs font-medium">{captureDisplay}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Setup & Notes */}
            <SectionTitle>Setup & Notes</SectionTitle>
            <div className="rounded-md border px-3 py-1">
              <Row label="Setup"><span className="capitalize">{setupTag === 'untagged' ? 'None' : setupTag}</span></Row>
              {notes.trim() && (
                <div className="border-t py-2">
                  <div className="whitespace-pre-wrap break-words text-xs">{notes.trim()}</div>
                </div>
              )}
            </div>

            {/* Executions */}
            <SectionTitle>Executions</SectionTitle>
            {mergedLegs.length > 0 ? (
              <div className="overflow-hidden rounded-md border">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-1 bg-muted/40 px-1.5 py-1 text-[11px] font-medium text-muted-foreground sm:px-2">
                  <span>Time</span>
                  <span className="px-1 sm:px-2">Action</span>
                  <span className="px-1 text-right sm:px-2">Price</span>
                  <span className="px-1 text-right sm:px-2">Qty</span>
                  <span className="text-right">P&L</span>
                </div>
                {mergedLegs.map((leg, i) => {
                  const gross = perFillGrossPnl(leg, side, entryPrice)
                  const qty = signedQty(leg.action, leg.shares)
                  const quantity = formatShares(Math.abs(qty))
                  return (
                    <div key={`${leg.time}-${leg.action}-${i}`} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] items-center gap-x-1 border-t px-1.5 py-1.5 text-[11px] sm:px-2">
                      <span className="flex flex-col font-mono leading-tight text-muted-foreground">
                        <LocalTime date={leg.time} dateOnly />
                        <LocalTime date={leg.time} timeOnly />
                      </span>
                      <span className={`px-1 font-medium sm:px-2 ${leg.action === 'BUY' ? 'text-emerald-700' : 'text-red-700'}`}>{leg.action}</span>
                      <span className="px-1 text-right sm:px-2">${leg.price.toFixed(2)}</span>
                      <span className="px-1 text-right sm:px-2">{qty > 0 ? `+${quantity}` : `-${quantity}`}</span>
                      <span className={`text-right ${gross != null && gross > 0 ? 'text-emerald-700' : gross != null && gross < 0 ? 'text-red-700' : ''}`}>
                        {gross != null ? `${gross >= 0 ? '+' : ''}$${gross.toFixed(2)}` : '—'}
                      </span>
                    </div>
                  )
                })}
              </div>
            ) : (
              <div className="rounded-md border px-3 py-2 text-xs text-muted-foreground">No execution data available.</div>
            )}

          </CardContent>
        </Card>
      </TabsContent>

      <TabsContent value="ai">
        <TradeAiAnalyzer tradeId={tradeId} />
      </TabsContent>
    </Tabs>
  )
}
