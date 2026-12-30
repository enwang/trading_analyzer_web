'use client'

import { memo, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ArrowLeft, Search, Trash2, X } from 'lucide-react'

import type { Trade } from '@/types/trade'
import { totalOpenTradePnl } from '@/lib/trade-pnl'
import {
  type DateRangeKey,
  DATE_RANGES,
  MARKET_TIME_ZONE,
  dateKeyInTimeZone,
  getLastMonthRange,
  getStartDate,
} from '@/lib/date-range'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LocalTime } from '@/components/ui/local-time'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  consumeTradesDataStale,
  markTradesDataStale,
  reconcileRefreshedDrafts,
  riskSharesForTrade,
} from '@/lib/trades'
import { formatShares } from '@/lib/format'
import {
  initialRiskFromStopLoss,
  riskAmountForTrade,
  suggestedStopLossFromRisk,
  usesStopLossFirstSizing,
} from '@/lib/market/stop-loss'
import { OverviewSyncButton } from '@/components/overview/overview-sync-button'

type OutcomeFilter = 'all' | 'win' | 'loss' | 'open' | 'marked' | 'lastweek' | 'lastmonth'
type SortKey =
  | 'symbol'
  | 'side'
  | 'entryTime'
  | 'exitTime'
  | 'holdDays'
  | 'shares'
  | 'entryPrice'
  | 'pnl'
  | 'pnlPct'
  | 'initialAmount'
  | 'initialRisk'
  | 'initialRiskPct'
  | 'currentPrice'
  | 'currentAmount'
  | 'currentRemainShares'
  | 'rMultiple'
  | 'outcome'
  | 'stopLoss'
  | 'currentStopLoss'
  | 'currentRisk'
  | 'currentRiskPct'
type SortDir = 'asc' | 'desc'
type ColumnId =
  | 'symbol'
  | 'side'
  | 'entryTime'
  | 'exitTime'
  | 'holdDays'
  | 'shares'
  | 'entryPrice'
  | 'pnl'
  | 'pnlPct'
  | 'initialAmount'
  | 'initialRisk'
  | 'initialRiskPct'
  | 'currentPrice'
  | 'currentAmount'
  | 'currentRemainShares'
  | 'rMultiple'
  | 'outcome'
  | 'setupTag'
  | 'notes'
  | 'stopLoss'
  | 'currentStopLoss'
  | 'currentRisk'
  | 'currentRiskPct'

const TradeNotesInput = memo(function TradeNotesInput({
  value,
  onCommit,
}: {
  value: string
  onCommit: (value: string) => void
}) {
  const [localValue, setLocalValue] = useState(value)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const commitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestValueRef = useRef(value)
  const committedValueRef = useRef(value)
  const onCommitRef = useRef(onCommit)

  useEffect(() => { onCommitRef.current = onCommit }, [onCommit])

  useEffect(() => {
    if (document.activeElement === textareaRef.current) return
    latestValueRef.current = value
    committedValueRef.current = value
    setLocalValue(value)
  }, [value])

  function commit(valueToCommit: string) {
    if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
    commitTimerRef.current = null
    if (valueToCommit === committedValueRef.current) return
    committedValueRef.current = valueToCommit
    onCommitRef.current(valueToCommit)
  }

  useEffect(() => () => {
    if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
    if (latestValueRef.current !== committedValueRef.current) {
      onCommitRef.current(latestValueRef.current)
    }
  }, [])

  return (
    <div className="group relative">
      <textarea
        ref={textareaRef}
        className="h-8 w-[160px] resize-none overflow-hidden rounded-md border px-2 py-1 text-xs leading-tight focus:h-20 focus:overflow-y-auto"
        value={localValue}
        onChange={(e) => {
          const next = e.target.value
          latestValueRef.current = next
          setLocalValue(next)
          if (commitTimerRef.current) clearTimeout(commitTimerRef.current)
          commitTimerRef.current = setTimeout(() => commit(next), 300)
        }}
        onBlur={() => commit(latestValueRef.current)}
        placeholder="Add notes"
        title={localValue}
        rows={1}
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
      />
      {localValue.trim() && (
        <div className="pointer-events-none absolute right-0 top-full z-30 mt-1 hidden w-72 max-w-[calc(100vw-2rem)] whitespace-pre-wrap rounded-md border bg-background p-2 text-xs leading-relaxed shadow-md group-hover:block group-focus-within:block">
          {localValue}
        </div>
      )}
    </div>
  )
})

const COLUMN_ORDER_STORAGE_KEY = 'trades-table-column-order-v1'
const FILTER_STORAGE_KEY = 'trades-table-last-filter-v1'
const TRADES_LAST_URL_STORAGE_KEY = 'trades-table-last-url'
const TRADES_LAST_SCROLL_STORAGE_KEY = 'trades-table-last-scroll'
const COLUMN_ORDER_ACCOUNT_URL = '/api/user-settings/trades-column-order'
const DASHBOARD_SCROLL_CONTAINER_ID = 'dashboard-scroll-container'
const LEGACY_COLUMN_MAP: Record<string, ColumnId> = {
  initialStopPct: 'notes',
}
const DEFAULT_COLUMN_ORDER: ColumnId[] = [
  'symbol',
  'side',
  'entryTime',
  'exitTime',
  'shares',
  'entryPrice',
  'stopLoss',
  // Open-trades "current state" group — hidden in all other views via openOnlyColumns.
  // Initial SL is hidden in Open Trades; Current SL is only for live risk.
  'currentPrice',
  'currentRemainShares',
  'currentStopLoss',
  'currentRisk',
  'currentRiskPct',
  'currentAmount',
  'pnl',
  'pnlPct',
  'initialAmount',
  'initialRisk',
  'rMultiple',
  'outcome',
  'setupTag',
  'notes',
  'holdDays',
  'initialRiskPct',
]
const SORT_KEYS: SortKey[] = [
  'symbol',
  'side',
  'entryTime',
  'exitTime',
  'holdDays',
  'shares',
  'entryPrice',
  'pnl',
  'pnlPct',
  'initialAmount',
  'initialRisk',
  'initialRiskPct',
  'currentPrice',
  'currentAmount',
  'currentRemainShares',
  'rMultiple',
  'outcome',
  'stopLoss',
  'currentStopLoss',
  'currentRisk',
  'currentRiskPct',
]
const TRADE_INITIAL_RISK_STORAGE_KEY = 'trades-table-initial-risk-v1'

function loadStoredInitialRisks(): Record<string, string> {
  if (typeof window === 'undefined') return {}
  const raw = window.localStorage.getItem(TRADE_INITIAL_RISK_STORAGE_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {}
  } catch {
    return {}
  }
}

function saveStoredInitialRisk(id: string, value: string) {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(
    TRADE_INITIAL_RISK_STORAGE_KEY,
    JSON.stringify({ ...loadStoredInitialRisks(), [id]: value })
  )
}

function normalizeColumnOrder(value: unknown): ColumnId[] {
  if (!Array.isArray(value)) return DEFAULT_COLUMN_ORDER
  const normalized = value.map((c) => LEGACY_COLUMN_MAP[String(c)] ?? String(c))
  const valid = normalized.filter((c): c is ColumnId => DEFAULT_COLUMN_ORDER.includes(c as ColumnId))
  const deduped: ColumnId[] = []
  for (const c of valid) {
    if (!deduped.includes(c)) deduped.push(c)
  }
  const missing = DEFAULT_COLUMN_ORDER.filter((c) => !deduped.includes(c))
  return deduped.length > 0 ? [...deduped, ...missing] : DEFAULT_COLUMN_ORDER
}

function pnlClass(outcome: string | null) {
  if (outcome === 'win') return 'text-emerald-600'
  if (outcome === 'loss') return 'text-red-600'
  return ''
}

function signedValueClass(value: number | null | undefined) {
  if (value == null) return ''
  if (value > 0) return 'text-emerald-600'
  if (value < 0) return 'text-red-600'
  return ''
}

function fmtPrice(n: number | null) {
  if (n == null) return '—'
  return `$${n.toFixed(2)}`
}

function fmtMoney(n: number) {
  return `$${n.toFixed(2)}`
}

function fmtHoldDuration(holdTimeMin: number | null, holdDays: number | null) {
  if (holdTimeMin != null) {
    if (holdTimeMin < 60) return `${Math.round(holdTimeMin)} min`
    const totalMinutes = Math.round(holdTimeMin)
    const days = Math.floor(totalMinutes / 1440)
    if (days >= 1) return `${days}d`
    return `${(totalMinutes / 60).toFixed(1)}h`
  }
  if (holdDays != null) return `${holdDays}d`
  return '—'
}

function OutcomeBadge({ outcome }: { outcome: string | null }) {
  if (outcome === 'win') {
    return <Badge className="border border-emerald-200 bg-emerald-100 text-emerald-700">Win</Badge>
  }
  if (outcome === 'loss') {
    return <Badge className="border border-red-200 bg-red-100 text-red-700">Loss</Badge>
  }
  if (outcome === 'breakeven') return <Badge variant="outline">Breakeven</Badge>
  if (outcome === 'open') return <Badge variant="secondary">Open</Badge>
  return <Badge variant="outline">{outcome ?? '—'}</Badge>
}

function getDashboardScrollContainer() {
  return document.getElementById(DASHBOARD_SCROLL_CONTAINER_ID)
}

function reorderColumn(columnOrder: ColumnId[], source: ColumnId, target: ColumnId) {
  if (source === target) return columnOrder
  const from = columnOrder.indexOf(source)
  const to = columnOrder.indexOf(target)
  if (from < 0 || to < 0) return columnOrder
  const next = [...columnOrder]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

export function TradesTable({ trades, accountEquity }: { trades: Trade[]; accountEquity?: number | null }) {
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const searchParamsString = searchParams.toString()
  const viewParam = searchParams.get('view')
  const sortParam = searchParams.get('sort')
  const dirParam = searchParams.get('dir')
  const symbolQueryParam = searchParams.get('q') ?? searchParams.get('symbol') ?? ''
  const initialFilter: OutcomeFilter =
    viewParam === 'win' || viewParam === 'loss' || viewParam === 'open' || viewParam === 'all' || viewParam === 'marked' || viewParam === 'lastweek' || viewParam === 'lastmonth'
      ? viewParam
      : 'all'
  const defaultSortKey: SortKey = initialFilter === 'open' ? 'currentRiskPct' : 'exitTime'
  const defaultSortDir: SortDir = initialFilter === 'open' ? 'desc' : 'desc'
  const initialSortKey: SortKey = sortParam && SORT_KEYS.includes(sortParam as SortKey)
    ? (sortParam as SortKey)
    : defaultSortKey
  const initialSortDir: SortDir = dirParam === 'asc' || dirParam === 'desc' ? dirParam : defaultSortDir
  const [isPending, startTransition] = useTransition()
  const [filter, setFilter] = useState<OutcomeFilter>(initialFilter)
  const [range, setRange] = useState<DateRangeKey>('All')
  const [symbolSearch, setSymbolSearch] = useState(() => symbolQueryParam)
  const [showTotal, setShowTotal] = useState(false)

  function selectRange(r: DateRangeKey) {
    setRange(r)
  }

  const startDate = getStartDate(range, { timeZone: MARKET_TIME_ZONE, marketWeekOpen: true })
  const marketWeekStartDate = getStartDate('WTD', { timeZone: MARKET_TIME_ZONE, marketWeekOpen: true })!
  const lastMonthRange = getLastMonthRange({ timeZone: MARKET_TIME_ZONE })

  const addonTradeIds = useMemo(() => {
    const openTrades = trades.filter((t) => t.exitTime == null || t.outcome === 'open')
    const earliest = new Map<string, string>()
    for (const t of openTrades) {
      if (!t.symbol || !t.entryTime) continue
      const prev = earliest.get(t.symbol)
      if (!prev || t.entryTime < prev) earliest.set(t.symbol, t.entryTime)
    }

    // Most recent closed trade per symbol — if it was a loss, later entries are not add-ons
    const mostRecentClosed = new Map<string, { exitTime: string; pnl: number | null }>()
    for (const t of trades) {
      if (t.exitTime == null || t.outcome === 'open' || !t.symbol) continue
      const prev = mostRecentClosed.get(t.symbol)
      if (!prev || t.exitTime > prev.exitTime) {
        mostRecentClosed.set(t.symbol, { exitTime: t.exitTime, pnl: t.pnl ?? null })
      }
    }

    return new Set(
      openTrades
        .filter((t) => {
          if (!t.symbol || !t.entryTime) return false
          const earliestOpen = earliest.get(t.symbol) ?? ''
          if (t.entryTime <= earliestOpen) return false
          const lastClosed = mostRecentClosed.get(t.symbol)
          // Only block add-on if the loss closed AFTER the earliest open entry
          if (lastClosed?.pnl != null && lastClosed.pnl < 0 && lastClosed.exitTime > earliestOpen) return false
          return true
        })
        .map((t) => t.id)
    )
  }, [trades])

  const initialDrafts = useMemo(
    () =>
      Object.fromEntries(
        trades.map((t) => [
          t.id,
          {
            setupTag: t.setupTag ?? 'untagged',
            notes: t.notes ?? '',
            initialRisk: usesStopLossFirstSizing(t.entryTime)
              ? (t.initialRiskAmount != null ? t.initialRiskAmount.toFixed(2) : '')
              : (t.initialRiskAmount != null
                  ? t.initialRiskAmount.toFixed(2)
                  : riskAmountForTrade(addonTradeIds.has(t.id)).toFixed(2)),
          },
        ])
      ),
    [trades, addonTradeIds]
  )
  const [drafts, setDrafts] = useState<Record<string, { setupTag: string; notes: string; initialRisk: string }>>(
    () => initialDrafts
  )
  const [sortKey, setSortKey] = useState<SortKey>(initialSortKey)
  const [sortDir, setSortDir] = useState<SortDir>(initialSortDir)
  const [columnOrder, setColumnOrder] = useState<ColumnId[]>(DEFAULT_COLUMN_ORDER)
  const [columnOrderHydrated, setColumnOrderHydrated] = useState(false)
  const [draggingColumn, setDraggingColumn] = useState<ColumnId | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [liveQuotes, setLiveQuotes] = useState<Record<string, number | null>>({})
  const [stopLossDrafts, setStopLossDrafts] = useState<Record<string, string>>(
    () => Object.fromEntries(trades.map((t) => [t.id, t.stopLoss?.toFixed(2) ?? '']))
  )
  const [currentStopLossDrafts, setCurrentStopLossDrafts] = useState<Record<string, string>>(
    () => Object.fromEntries(trades.map((t) => [t.id, (t.currentStopLoss ?? t.stopLoss)?.toFixed(2) ?? '']))
  )
  const savedRef = useRef<Record<string, { setupTag: string; notes: string; initialRisk: string }>>(initialDrafts)
  const draftsRef = useRef<Record<string, { setupTag: string; notes: string; initialRisk: string }>>({})
  const timersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const savedStopLossRef = useRef<Record<string, string>>(
    Object.fromEntries(trades.map((t) => [t.id, t.stopLoss?.toFixed(2) ?? '']))
  )
  const savedCurrentStopLossRef = useRef<Record<string, string>>(
    Object.fromEntries(trades.map((t) => [t.id, (t.currentStopLoss ?? t.stopLoss)?.toFixed(2) ?? '']))
  )
  const userMovedColumnRef = useRef(false)
  const columnOrderSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const currentStopLossDraftsRef = useRef<Record<string, string>>({})
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set())
  // Back navigation restores this page from the router cache, so edits saved
  // on a trade detail page would not show here until a hard refresh. Detail
  // saves flag the data as stale; refetch this page when we return to it.
  useEffect(() => {
    const refreshIfStale = () => {
      if (consumeTradesDataStale()) router.refresh()
    }
    refreshIfStale()
    window.addEventListener('popstate', refreshIfStale)
    window.addEventListener('pageshow', refreshIfStale)
    return () => {
      window.removeEventListener('popstate', refreshIfStale)
      window.removeEventListener('pageshow', refreshIfStale)
    }
  }, [router])

  // After a refetch, adopt the fresh stop values for rows that are not being
  // edited in this table (the drafts otherwise only seed on first mount).
  useEffect(() => {
    setStopLossDrafts((prev) => {
      let changed = false
      const next = { ...prev }
      for (const t of trades) {
        const serverValue = t.stopLoss?.toFixed(2) ?? ''
        if (prev[t.id] === savedStopLossRef.current[t.id] && prev[t.id] !== serverValue) {
          next[t.id] = serverValue
          savedStopLossRef.current[t.id] = serverValue
          changed = true
        }
      }
      return changed ? next : prev
    })
    setCurrentStopLossDrafts((prev) => {
      let changed = false
      const next = { ...prev }
      for (const t of trades) {
        const serverValue = (t.currentStopLoss ?? t.stopLoss)?.toFixed(2) ?? ''
        if (prev[t.id] === savedCurrentStopLossRef.current[t.id] && prev[t.id] !== serverValue) {
          next[t.id] = serverValue
          savedCurrentStopLossRef.current[t.id] = serverValue
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [trades])

  // Same for journal drafts (setup/notes/initial risk): returning from
  // another tab can restore this page from the router cache with pre-save
  // notes, then router.refresh() delivers the saved notes as new props.
  // Adopt them for clean rows; never overwrite an unsaved edit.
  useEffect(() => {
    setDrafts((prev) => {
      const reconciled = reconcileRefreshedDrafts(
        prev,
        savedRef.current,
        initialDrafts,
        (a, b) => a.setupTag === b.setupTag && a.notes === b.notes && a.initialRisk === b.initialRisk,
      )
      savedRef.current = reconciled.saved
      const changed = Object.entries(reconciled.drafts).some(([id, draft]) => {
        const previous = prev[id]
        return !previous
          || previous.setupTag !== draft.setupTag
          || previous.notes !== draft.notes
          || previous.initialRisk !== draft.initialRisk
      })
      return changed ? reconciled.drafts : prev
    })
  }, [initialDrafts])

  const tradeById = useMemo(() => new Map(trades.map((t) => [t.id, t])), [trades])
  const currentListUrl = useMemo(
    () => `${pathname}${searchParamsString ? `?${searchParamsString}` : ''}`,
    [pathname, searchParamsString]
  )

  const filtered = useMemo(() => {
    const visible = trades.filter((t) => !deletedIds.has(t.id))
    let byOutcome: typeof visible
    if (filter === 'all') byOutcome = visible
    else if (filter === 'marked') byOutcome = visible.filter((t) => t.needsReview)
    else if (filter === 'lastweek') {
      byOutcome = visible.filter((t) => {
        // Any execution leg (partial buy or sell) this market week.
        if (t.executionLegs?.some(leg => {
          const legDate = dateKeyInTimeZone(leg.time, MARKET_TIME_ZONE)
          return legDate != null && legDate >= marketWeekStartDate
        })) return true
        const entryDate = t.entryTime ? dateKeyInTimeZone(t.entryTime, MARKET_TIME_ZONE) : null
        const exitDate = t.exitTime ? dateKeyInTimeZone(t.exitTime, MARKET_TIME_ZONE) : null
        return (entryDate != null && entryDate >= marketWeekStartDate)
            || (exitDate != null && exitDate >= marketWeekStartDate)
      })
    } else if (filter === 'lastmonth') {
      byOutcome = visible.filter((t) => {
        const inLastMonth = (dateKey: string | null) =>
          dateKey != null && dateKey >= lastMonthRange.start && dateKey < lastMonthRange.endExclusive
        if (t.executionLegs?.some(leg => inLastMonth(dateKeyInTimeZone(leg.time, MARKET_TIME_ZONE)))) return true
        const entryDate = t.entryTime ? dateKeyInTimeZone(t.entryTime, MARKET_TIME_ZONE) : null
        const exitDate = t.exitTime ? dateKeyInTimeZone(t.exitTime, MARKET_TIME_ZONE) : null
        return inLastMonth(entryDate) || inLastMonth(exitDate)
      })
    } else byOutcome = visible.filter((t) => t.outcome === filter)
    const byDate = !startDate ? byOutcome : byOutcome.filter((t) => {
      if (t.exitTime == null || t.outcome === 'open') return true
      const exitDate = dateKeyInTimeZone(t.exitTime, MARKET_TIME_ZONE)
      return exitDate != null && exitDate >= startDate
    })
    const symbolQuery = symbolSearch.trim().toUpperCase()
    if (!symbolQuery) return byDate
    return byDate.filter((t) => t.symbol.toUpperCase().includes(symbolQuery))
  }, [trades, filter, deletedIds, startDate, marketWeekStartDate, lastMonthRange.start, lastMonthRange.endExclusive, symbolSearch])

  const visibleColumnOrder = useMemo(() => {
    const openOnlyColumns: ColumnId[] = ['currentPrice', 'currentAmount', 'currentRemainShares', 'currentStopLoss', 'currentRisk', 'currentRiskPct']
    const openHideColumns: ColumnId[] = ['exitTime', 'outcome', 'setupTag', 'notes', 'stopLoss', 'initialRisk']
    if (filter === 'open') {
      const next: ColumnId[] = columnOrder.filter((col) => !openHideColumns.includes(col))
      for (const col of openOnlyColumns) {
        if (!next.includes(col)) next.push(col)
      }
      return next
    }
    return columnOrder.filter((col) => !openOnlyColumns.includes(col))
  }, [columnOrder, filter])

  useEffect(() => {
    setFilter(initialFilter)
  }, [initialFilter])

  // Restore last-used filter when navigating to /trades with no ?view= param
  useEffect(() => {
    if (viewParam) return
    const saved = localStorage.getItem(FILTER_STORAGE_KEY) as OutcomeFilter | null
    const valid: OutcomeFilter[] = ['all', 'win', 'loss', 'open', 'marked', 'lastweek', 'lastmonth']
    if (saved && valid.includes(saved) && saved !== 'all') {
      setFilter(saved)
      const params = new URLSearchParams(searchParams.toString())
      params.set('view', saved)
      router.replace(`${pathname}?${params.toString()}`, { scroll: false })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setSortKey(initialSortKey)
    setSortDir(initialSortDir)
  }, [initialSortKey, initialSortDir])

  useEffect(() => {
    setSymbolSearch(symbolQueryParam)
  }, [symbolQueryParam])

  useEffect(() => {
    const restoreUrl = window.sessionStorage.getItem(TRADES_LAST_URL_STORAGE_KEY)
    if (restoreUrl !== currentListUrl) return

    const raw = window.sessionStorage.getItem(TRADES_LAST_SCROLL_STORAGE_KEY)
    if (!raw) return
    window.sessionStorage.removeItem(TRADES_LAST_SCROLL_STORAGE_KEY)

    const scrollY = Number(raw)
    if (!Number.isFinite(scrollY)) return

    const frame = window.requestAnimationFrame(() => {
      const container = getDashboardScrollContainer()
      if (container) container.scrollTop = scrollY
    })

    return () => window.cancelAnimationFrame(frame)
  }, [currentListUrl, filtered.length])

  useEffect(() => {
    const raw = window.localStorage.getItem(COLUMN_ORDER_STORAGE_KEY)
    if (raw) {
      try {
        setColumnOrder(normalizeColumnOrder(JSON.parse(raw)))
      } catch {
        // Ignore invalid saved layout.
      }
    }
    setColumnOrderHydrated(true)
  }, [])

  useEffect(() => {
    if (!columnOrderHydrated) return
    window.localStorage.setItem(COLUMN_ORDER_STORAGE_KEY, JSON.stringify(columnOrder))
  }, [columnOrder, columnOrderHydrated])

  useEffect(() => {
    return () => {
      if (columnOrderSaveTimerRef.current) {
        clearTimeout(columnOrderSaveTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!columnOrderHydrated) return

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 2500)
    const run = () => {
      fetch(COLUMN_ORDER_ACCOUNT_URL, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: { columnOrder?: unknown } | null) => {
          if (controller.signal.aborted || userMovedColumnRef.current) return
          if (Array.isArray(json?.columnOrder)) {
            setColumnOrder(normalizeColumnOrder(json.columnOrder))
          }
        })
        .catch(() => {})
        .finally(() => clearTimeout(timeout))
    }

    if ('requestIdleCallback' in window) {
      const idleId = window.requestIdleCallback(run, { timeout: 1200 })
      return () => {
        window.cancelIdleCallback(idleId)
        clearTimeout(timeout)
        controller.abort()
      }
    }

    const timer = setTimeout(run, 800)
    return () => {
      clearTimeout(timer)
      clearTimeout(timeout)
      controller.abort()
    }
  }, [columnOrderHydrated])

  useEffect(() => {
    const openSymbols = Array.from(
      new Set(
        trades
          .filter((t) => t.exitTime == null || t.outcome === 'open')
          .map((t) => t.symbol?.trim().toUpperCase())
          .filter((symbol): symbol is string => Boolean(symbol))
      )
    )

    if (openSymbols.length === 0) {
      setLiveQuotes({})
      return
    }

    let cancelled = false

    async function loadQuotes() {
      try {
        const res = await fetch(`/api/market/quotes?symbols=${encodeURIComponent(openSymbols.join(','))}`, {
          cache: 'no-store',
        })
        if (!res.ok) return
        const json = await res.json() as { quotes?: Record<string, number | null> }
        if (!cancelled) {
          setLiveQuotes(json.quotes ?? {})
        }
      } catch {
        if (!cancelled) {
          setLiveQuotes({})
        }
      }
    }

    void loadQuotes()

    return () => {
      cancelled = true
    }
  }, [trades])

  const title = filter === 'all'
    ? 'All Trades'
    : filter === 'win'
      ? 'Winning Trades'
      : filter === 'loss'
        ? 'Losing Trades'
        : filter === 'lastweek'
          ? 'Last Week'
          : filter === 'lastmonth'
            ? 'Last Month'
            : filter === 'marked'
              ? 'Marked to Revisit'
              : 'Open Trades'

  function initialAmount(t: Trade) {
    const shares = displayShares(t)
    if (t.entryPrice == null || shares == null) return null
    return Math.abs(t.entryPrice * shares)
  }

  function displayShares(t: Trade) {
    const openingShares = riskShares(t)
    return openingShares ?? t.shares ?? null
  }

  function currentRemainShares(t: Trade) {
    if (t.exitTime != null && t.outcome !== 'open') return null
    return t.shares != null ? Math.abs(t.shares) : null
  }

  function currentPrice(t: Trade) {
    if (t.exitTime != null && t.outcome !== 'open') return null
    return liveQuotes[t.symbol.trim().toUpperCase()] ?? null
  }

  function currentAmount(t: Trade) {
    const remain = currentRemainShares(t)
    const price = currentPrice(t)
    if (remain == null || price == null) return null
    return Math.abs(remain * price)
  }

  function computeCurrentRisk(t: Trade, stopLoss: number | null | undefined): number | null {
    const price = currentPrice(t)
    const remain = currentRemainShares(t)
    if (price == null || remain == null || stopLoss == null || !t.side) return null
    const riskPerShare = t.side === 'long' ? price - stopLoss : stopLoss - price
    return Math.max(0, riskPerShare * Math.abs(remain))
  }

  function computeCurrentRiskPct(t: Trade, stopLoss: number | null | undefined): number | null {
    const risk = computeCurrentRisk(t, stopLoss)
    if (risk == null || accountEquity == null || accountEquity <= 0) return null
    return (risk / accountEquity) * 100
  }

  function currentWin(t: Trade) {
    return totalOpenTradePnl({
      side: t.side,
      entryPrice: t.entryPrice,
      remainingShares: currentRemainShares(t),
      currentPrice: currentPrice(t),
      realizedPnl: t.pnl,
    })
  }

  function riskShares(t: Trade): number | null {
    return riskSharesForTrade(t)
  }

  function initialRisk(t: Trade, stopLossOverride?: number | null) {
    if (usesStopLossFirstSizing(t.entryTime)) {
      const stopLoss = stopLossOverride ?? t.stopLoss
      if (stopLoss == null) return null
      return initialRiskFromStopLoss(t.side, t.entryPrice, riskShares(t), stopLoss)
    }
    if (stopLossOverride != null) {
      return initialRiskFromStopLoss(t.side, t.entryPrice, riskShares(t), stopLossOverride)
    }
    return riskAmountForTrade(addonTradeIds.has(t.id))
  }

  function initialRiskPct(t: Trade, stopLossOverride?: number | null) {
    const stopLoss = stopLossOverride ?? t.stopLoss
    if (!t.side || t.entryPrice == null || stopLoss == null || t.entryPrice === 0) return null
    const riskPerShare = t.side === 'long' ? t.entryPrice - stopLoss : stopLoss - t.entryPrice
    if (!Number.isFinite(riskPerShare) || riskPerShare <= 0) return null
    return Math.abs((riskPerShare / t.entryPrice) * 100)
  }

  function computedR(t: Trade, stopLossOverride?: number | null) {
    const stopLoss = stopLossOverride ?? t.stopLoss
    const totalRisk = initialRisk(t, stopLoss)
    if (totalRisk == null || totalRisk <= 0) return null
    const totalReward =
      t.exitTime == null || t.outcome === 'open'
        ? currentWin(t)
        : t.pnl
    if (totalReward == null) return null
    const r = totalReward / totalRisk
    return Number.isFinite(r) ? r : null
  }

  function effectiveHoldTimeMin(t: Trade) {
    if (t.holdTimeMin != null) return t.holdTimeMin
    if ((t.exitTime == null || t.outcome === 'open') && t.entryTime) {
      const entryMs = Date.parse(t.entryTime)
      if (!Number.isNaN(entryMs)) {
        return Math.max(0, (Date.now() - entryMs) / 60000)
      }
    }
    return null
  }

  // Derived display values for the mobile card list. Mirrors the desktop
  // table cells exactly (same draft-aware stop loss, open-trade P&L/P&L %
  // and R computations) so both views always show identical numbers.
  function mobileTradeView(t: Trade) {
    const stopLossFirst = usesStopLossFirstSizing(t.entryTime)
    const draftInitialRisk =
      drafts[t.id]?.initialRisk
      ?? (stopLossFirst ? '' : riskAmountForTrade(addonTradeIds.has(t.id)).toFixed(2))
    const parsedDraftInitialRisk = draftInitialRisk.trim() === '' ? null : Number(draftInitialRisk)
    const stopLossDraftValue = stopLossDrafts[t.id] ?? t.stopLoss?.toFixed(2) ?? ''
    const parsedStopLossDraft = stopLossDraftValue !== '' ? Number(stopLossDraftValue) : null
    const effectiveInitialStopLoss = stopLossFirst
      ? (parsedStopLossDraft != null && Number.isFinite(parsedStopLossDraft) && parsedStopLossDraft > 0
          ? parsedStopLossDraft
          : t.stopLoss)
      : (parsedDraftInitialRisk != null && Number.isFinite(parsedDraftInitialRisk)
          ? suggestedStopLossFromRisk(t.side, t.entryPrice, riskShares(t), parsedDraftInitialRisk)
          : t.stopLoss)
    const currentStopLossDraftValue = currentStopLossDrafts[t.id] ?? (t.currentStopLoss ?? t.stopLoss)?.toFixed(2) ?? ''
    const parsedCurrentStopLossDraft = currentStopLossDraftValue !== '' ? Number(currentStopLossDraftValue) : null
    const currentStopLoss = parsedCurrentStopLossDraft != null && Number.isFinite(parsedCurrentStopLossDraft) && parsedCurrentStopLossDraft > 0
      ? parsedCurrentStopLossDraft
      : t.currentStopLoss ?? effectiveInitialStopLoss
    const isOpen = t.exitTime == null || t.outcome === 'open'
    let displayPnl: number | null = t.pnl
    if (isOpen) {
      const win = currentWin(t)
      if (win != null) displayPnl = win
    }
    let displayPct: number | null = isOpen ? null : t.pnlPct
    if (isOpen) {
      const price = currentPrice(t)
      if (t.entryPrice != null && price != null && t.entryPrice > 0) {
        displayPct = t.side === 'long' ? (price - t.entryPrice) / t.entryPrice : (t.entryPrice - price) / t.entryPrice
      }
    }
    return {
      isOpen,
      displayPnl,
      displayPct,
      r: computedR(t, effectiveInitialStopLoss) ?? t.rMultiple,
      priceNow: currentPrice(t),
      currentRisk: computeCurrentRisk(t, currentStopLoss),
    }
  }

  function valueForSort(t: Trade, key: SortKey): string | number | null {
    const stopLossFirst = usesStopLossFirstSizing(t.entryTime)
    const effectiveStopLoss = stopLossFirst
      ? (() => {
          const draftStopLoss = stopLossDrafts[t.id]
          const parsedDraftStopLoss = draftStopLoss != null && draftStopLoss.trim() !== '' ? Number(draftStopLoss) : null
          return parsedDraftStopLoss != null && Number.isFinite(parsedDraftStopLoss) && parsedDraftStopLoss > 0
            ? parsedDraftStopLoss
            : t.stopLoss
        })()
      : (() => {
          const draftInitialRisk = drafts[t.id]?.initialRisk
          const parsedDraftInitialRisk = draftInitialRisk != null && draftInitialRisk.trim() !== '' ? Number(draftInitialRisk) : null
          return parsedDraftInitialRisk != null && Number.isFinite(parsedDraftInitialRisk)
            ? suggestedStopLossFromRisk(t.side, t.entryPrice, riskShares(t), parsedDraftInitialRisk)
            : t.stopLoss
        })()

    switch (key) {
      case 'symbol':
        return t.symbol ?? null
      case 'side':
        return t.side ?? null
      case 'entryTime':
        return t.entryTime ? new Date(t.entryTime).getTime() : null
      case 'exitTime':
        return t.exitTime ? new Date(t.exitTime).getTime() : null
      case 'holdDays':
        return effectiveHoldTimeMin(t) ?? t.holdDays ?? null
      case 'shares':
        return displayShares(t)
      case 'entryPrice':
        return t.entryPrice ?? null
      case 'pnl':
        return t.exitTime == null || t.outcome === 'open' ? currentWin(t) : t.pnl ?? null
      case 'pnlPct':
        return t.pnlPct ?? null
      case 'initialAmount':
        return initialAmount(t)
      case 'initialRisk':
        return initialRisk(t, effectiveStopLoss)
      case 'initialRiskPct':
        return initialRiskPct(t, effectiveStopLoss)
      case 'currentPrice':
        return currentPrice(t)
      case 'currentAmount':
        return currentAmount(t)
      case 'currentRemainShares':
        return currentRemainShares(t)
      case 'rMultiple':
        return computedR(t, effectiveStopLoss) ?? t.rMultiple ?? null
      case 'outcome':
        return t.outcome ?? null
      case 'stopLoss': {
        const dv = stopLossDrafts[t.id] ?? ''
        const pv = dv !== '' ? Number(dv) : null
        return pv != null && Number.isFinite(pv) && pv > 0 ? pv : t.stopLoss
      }
      case 'currentStopLoss': {
        const dv = currentStopLossDrafts[t.id] ?? ''
        const pv = dv !== '' ? Number(dv) : null
        return pv != null && Number.isFinite(pv) && pv > 0 ? pv : t.currentStopLoss ?? t.stopLoss
      }
      case 'currentRisk': {
        const dv = currentStopLossDrafts[t.id] ?? ''
        const pv = dv !== '' ? Number(dv) : null
        const sl = pv != null && Number.isFinite(pv) && pv > 0 ? pv : t.currentStopLoss ?? t.stopLoss
        return computeCurrentRisk(t, sl)
      }
      case 'currentRiskPct': {
        const dv = currentStopLossDrafts[t.id] ?? ''
        const pv = dv !== '' ? Number(dv) : null
        const sl = pv != null && Number.isFinite(pv) && pv > 0 ? pv : t.currentStopLoss ?? t.stopLoss
        return computeCurrentRiskPct(t, sl)
      }
      default:
        return null
    }
  }

  function compareTrades(a: Trade, b: Trade): number {
    if (sortKey === 'exitTime') {
      const aIsOpen = a.exitTime == null || a.outcome === 'open'
      const bIsOpen = b.exitTime == null || b.outcome === 'open'

      if (aIsOpen && !bIsOpen) return -1
      if (!aIsOpen && bIsOpen) return 1

      if (aIsOpen && bIsOpen) {
        const entryA = a.entryTime ? new Date(a.entryTime).getTime() : null
        const entryB = b.entryTime ? new Date(b.entryTime).getTime() : null
        const openDir = sortDir === 'asc' ? 1 : -1
        if (entryA == null && entryB == null) return 0
        if (entryA == null) return 1
        if (entryB == null) return -1
        return (entryA - entryB) * openDir
      }
    }

    const va = valueForSort(a, sortKey)
    const vb = valueForSort(b, sortKey)
    const dir = sortDir === 'asc' ? 1 : -1
    if (va == null && vb == null) return 0
    if (va == null) return 1
    if (vb == null) return -1
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir
    return String(va).localeCompare(String(vb)) * dir
  }

  function toggleSort(nextKey: SortKey) {
    const nextDir: SortDir = sortKey === nextKey ? (sortDir === 'asc' ? 'desc' : 'asc') : 'desc'
    setSortKey(nextKey)
    setSortDir(nextDir)
    const params = new URLSearchParams(searchParams.toString())
    params.set('sort', nextKey)
    params.set('dir', nextDir)
    router.replace(`${pathname}?${params.toString()}`, { scroll: false })
  }

  function sortMarker(key: SortKey) {
    if (sortKey !== key) return ''
    return sortDir === 'asc' ? ' ↑' : ' ↓'
  }

  function moveColumn(source: ColumnId, target: ColumnId) {
    const next = reorderColumn(columnOrder, source, target)
    if (next === columnOrder) return
    userMovedColumnRef.current = true
    setColumnOrder(next)
    if (columnOrderSaveTimerRef.current) clearTimeout(columnOrderSaveTimerRef.current)
    columnOrderSaveTimerRef.current = setTimeout(() => {
      fetch(COLUMN_ORDER_ACCOUNT_URL, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ columnOrder: next }),
      }).catch(() => {})
    }, 700)
  }

  function sortableHeader(label: string, key?: SortKey) {
    if (!key) return label
    return (
      <button type="button" className="font-medium" onClick={() => toggleSort(key)}>
        {label}{sortMarker(key)}
      </button>
    )
  }

  const sortedFiltered = useMemo(() => {
    if (filter === 'lastweek' || filter === 'lastmonth') {
      return [...filtered].sort((a, b) => {
        const lastTs = (t: typeof filtered[number]) => {
          const times = [
            t.entryTime ? Date.parse(t.entryTime) : NaN,
            t.exitTime ? Date.parse(t.exitTime) : NaN,
            ...(t.executionLegs?.map(l => Date.parse(l.time)) ?? []),
          ]
          return Math.max(...times.filter(Number.isFinite))
        }
        return lastTs(b) - lastTs(a)
      })
    }
    return [...filtered].sort(compareTrades)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered, filter, sortKey, sortDir, drafts, stopLossDrafts, currentStopLossDrafts, liveQuotes])

  async function deleteTrade(id: string) {
    if (!window.confirm('Delete this trade? This cannot be undone.')) return
    const res = await fetch(`/api/trades/${id}`, { method: 'DELETE' })
    if (res.ok) {
      markTradesDataStale()
      setDeletedIds((prev) => new Set([...prev, id]))
    } else {
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Failed to delete trade')
    }
  }

  function updateDraft(
    id: string,
    key: 'setupTag' | 'notes' | 'initialRisk',
    value: string
  ) {
    setDrafts((prev) => {
      const next = {
        ...prev,
        [id]: {
          setupTag: prev[id]?.setupTag ?? 'untagged',
          notes: prev[id]?.notes ?? '',
          initialRisk: prev[id]?.initialRisk ?? '',
          [key]: value,
        },
      }
      draftsRef.current = next
      return next
    })
  }

  function setFilterAndUrl(next: OutcomeFilter) {
    getDashboardScrollContainer()?.scrollTo({ top: 0 })
    startTransition(() => {
      setFilter(next)
    })
    const params = new URLSearchParams(searchParams.toString())
    params.set('view', next)
    router.replace(`${pathname}?${params.toString()}`, { scroll: false })
    localStorage.setItem(FILTER_STORAGE_KEY, next)
  }

  function setSymbolSearchAndUrl(next: string) {
    const normalized = next.toUpperCase()
    setSymbolSearch(normalized)

    const params = new URLSearchParams(searchParams.toString())
    if (normalized.trim()) {
      params.set('q', normalized.trim())
    } else {
      params.delete('q')
      params.delete('symbol')
    }
    router.replace(`${pathname}${params.toString() ? `?${params.toString()}` : ''}`, { scroll: false })
  }


  async function saveTradeFields(id: string, draft: { setupTag: string; notes: string; initialRisk: string }) {
    setError(null)
    try {
      const journalRes = await fetch(`/api/trades/${id}/journal`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupTag: draft.setupTag,
          notes: draft.notes,
        }),
      })
      const journalJson = await journalRes.json()
      if (!journalRes.ok) {
        setError(journalJson.error ?? 'Failed to save journal')
        return
      }

      const trade = tradeById.get(id)
      if (trade && !usesStopLossFirstSizing(trade.entryTime)) {
        const parsedInitialRisk = draft.initialRisk.trim() === '' ? null : Number(draft.initialRisk)
        if (parsedInitialRisk != null && (!Number.isFinite(parsedInitialRisk) || parsedInitialRisk <= 0)) {
          return
        }
        const systemDefaultRisk = riskAmountForTrade(addonTradeIds.has(id))
        const isCustomRisk = parsedInitialRisk == null || parsedInitialRisk !== systemDefaultRisk
        const parsedStopLoss = parsedInitialRisk != null
          ? suggestedStopLossFromRisk(trade.side, trade.entryPrice, riskShares(trade), parsedInitialRisk)
          : null
        const nextR = computedR(trade, parsedStopLoss)
        const riskRes = await fetch(`/api/trades/${id}/risk`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            stopLoss: parsedStopLoss,
            rMultiple: nextR,
            // Only persist custom risk amounts and lock stop_loss when user explicitly changed it
            ...(isCustomRisk ? {
              initialRiskAmount: parsedInitialRisk,
              stopLossLocked: parsedInitialRisk != null,
            } : {}),
          }),
        })
        const riskJson = await riskRes.json()
        if (!riskRes.ok) {
          setError(riskJson.error ?? 'Failed to save risk values')
          return
        }
      }

      saveStoredInitialRisk(id, draft.initialRisk)
      savedRef.current[id] = draft
      // The router cache still holds the pre-save trades page; flag it so
      // leaving to another tab and coming back refetches instead of
      // restoring stale notes.
      markTradesDataStale()
    } catch {
      setError('Failed to save trade values')
    }
  }

  async function saveInitialStopLoss(id: string, value: string) {
    const stopLoss = value.trim() === '' ? null : Number(value)
    if (stopLoss != null && (!Number.isFinite(stopLoss) || stopLoss <= 0)) return
    const trade = tradeById.get(id)
    if (!trade) return
    const nextR = stopLoss != null ? computedR(trade, stopLoss) : null
    const nextInitialRisk = stopLoss != null
      ? initialRiskFromStopLoss(trade.side, trade.entryPrice, riskShares(trade), stopLoss)
      : null
    const currentDraft = currentStopLossDraftsRef.current[id] ?? ''
    // Current SL inherits the initial stop until explicitly set on its own:
    // editing Initial SL while current_stop_loss is still null must move
    // Current SL with it (the draft is pre-filled with the inherited value,
    // so an empty-draft check would never fire).
    const initializesCurrentStopLoss =
      stopLoss != null && trade.currentStopLoss == null
    try {
      const response = await fetch(`/api/trades/${id}/risk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stopLoss,
          rMultiple: nextR,
          stopLossLocked: stopLoss != null,
          initialRiskAmount: nextInitialRisk,
        }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        setError(body.error ?? 'Failed to save Initial SL')
        const previousValue = trade.stopLoss?.toFixed(2) ?? ''
        savedStopLossRef.current[id] = previousValue
        setStopLossDrafts((prev) => ({ ...prev, [id]: previousValue }))
        return
      }
      markTradesDataStale()
      if (initializesCurrentStopLoss && stopLoss != null) {
        const nextValue = stopLoss.toFixed(2)
        savedCurrentStopLossRef.current[id] = nextValue
        setCurrentStopLossDrafts((prev) => ({ ...prev, [id]: nextValue }))
      }
    } catch {
      setError('Failed to save Initial SL')
    }
  }

  async function saveCurrentStopLoss(id: string, value: string) {
    const currentStopLoss = value.trim() === '' ? null : Number(value)
    if (currentStopLoss != null && (!Number.isFinite(currentStopLoss) || currentStopLoss <= 0)) return
    const trade = tradeById.get(id)
    if (!trade) return
    const nextR = trade.stopLoss != null ? computedR(trade, trade.stopLoss) : null
    try {
      const response = await fetch(`/api/trades/${id}/risk`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stopLoss: trade.stopLoss,
          currentStopLoss,
          rMultiple: nextR,
          stopLossLocked: trade.stopLoss != null,
          initialRiskAmount: trade.initialRiskAmount,
        }),
      })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        setError(body.error ?? 'Failed to save Current SL')
        const previousValue = (trade.currentStopLoss ?? trade.stopLoss)?.toFixed(2) ?? ''
        savedCurrentStopLossRef.current[id] = previousValue
        setCurrentStopLossDrafts((prev) => ({ ...prev, [id]: previousValue }))
      } else {
        markTradesDataStale()
      }
    } catch {
      setError('Failed to save Current SL')
    }
  }

  function commitInitialStopLoss(id: string, value: string) {
    if (savedStopLossRef.current[id] === value) return
    savedStopLossRef.current[id] = value
    void saveInitialStopLoss(id, value)
  }

  function commitCurrentStopLoss(id: string, value: string) {
    if (savedCurrentStopLossRef.current[id] === value) return
    savedCurrentStopLossRef.current[id] = value
    void saveCurrentStopLoss(id, value)
  }

  useEffect(() => {
    currentStopLossDraftsRef.current = currentStopLossDrafts
  }, [currentStopLossDrafts])

  useEffect(() => {
    draftsRef.current = drafts
    for (const [id, draft] of Object.entries(drafts)) {
      const saved = savedRef.current[id]
      if (
        saved &&
        saved.setupTag === draft.setupTag &&
        saved.notes === draft.notes &&
        saved.initialRisk === draft.initialRisk
      ) {
        continue
      }

      if (timersRef.current[id]) {
        clearTimeout(timersRef.current[id])
      }
      timersRef.current[id] = setTimeout(() => {
        void saveTradeFields(id, draft)
      }, 700)
    }
    // No cleanup here — clearing all timers on every drafts change would cancel
    // the user's in-flight save when any other draft (e.g. auto-stop) updates.
  }, [drafts])

  // Flush any pending draft saves before unmount (e.g. client-side navigation away)
  const saveTradeFieldsRef = useRef(saveTradeFields)
  useEffect(() => { saveTradeFieldsRef.current = saveTradeFields })
  useEffect(() => {
    function flushPending() {
      for (const [id, timer] of Object.entries(timersRef.current)) {
        clearTimeout(timer)
        const draft = draftsRef.current[id]
        const saved = savedRef.current[id]
        if (!draft || !saved) continue
        if (draft.setupTag === saved.setupTag && draft.notes === saved.notes && draft.initialRisk === saved.initialRisk) continue
        void saveTradeFieldsRef.current(id, draft)
      }
      timersRef.current = {}
    }
    window.addEventListener('pagehide', flushPending)
    return () => {
      window.removeEventListener('pagehide', flushPending)
      flushPending()
    }
  }, [])

  // On mount: backfill any trades that are missing a stop loss in the DB.
  // This is a one-time server-side calculation — stop losses are stored permanently
  // and never recalculated once set. After backfill, refresh to show the new values.
  useEffect(() => {
    const hasMissing = trades.some(
      (t) => t.stopLoss == null && t.side && t.entryTime && !usesStopLossFirstSizing(t.entryTime)
    )
    if (!hasMissing) return

    fetch('/api/trades/backfill-stop-losses', { method: 'POST' })
      .then((res) => res.json())
      .then((json: { backfilled?: number }) => {
        if ((json.backfilled ?? 0) > 0) {
          router.refresh()
        }
      })
      .catch(() => {/* silently ignore backfill errors */})
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])


  const totalStats = (() => {
    let totalPnl = 0
    let counted = 0
    let wins = 0
    let losses = 0
    let openCount = 0
    for (const t of filtered) {
      const isOpen = t.exitTime == null || t.outcome === 'open'
      const pnl = isOpen ? currentWin(t) : t.pnl
      if (isOpen) openCount += 1
      if (pnl == null) continue
      totalPnl += pnl
      counted += 1
      if (!isOpen && pnl > 0) wins += 1
      if (!isOpen && pnl < 0) losses += 1
    }
    return { totalPnl, counted, wins, losses, openCount }
  })()
  const totalSummaryText = (
    <>
      <span className="font-medium">
        Total P&amp;L{' '}
        <span className={signedValueClass(totalStats.totalPnl)}>
          {totalStats.totalPnl >= 0 ? '+' : '-'}${Math.abs(totalStats.totalPnl).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </span>
      </span>
      <span className="text-muted-foreground">{filtered.length} trades</span>
      {totalStats.wins + totalStats.losses > 0 && (
        <span className="text-muted-foreground">
          {totalStats.wins}W / {totalStats.losses}L · {((totalStats.wins / (totalStats.wins + totalStats.losses)) * 100).toFixed(0)}% win
        </span>
      )}
      {totalStats.openCount > 0 && <span className="text-muted-foreground">{totalStats.openCount} open (live)</span>}
      {totalStats.counted < filtered.length && (
        <span className="text-muted-foreground">{filtered.length - totalStats.counted} without P&amp;L excluded</span>
      )}
    </>
  )

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          {(searchParams.get('symbol') || searchParams.get('date')) && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => router.push(searchParams.get('date') ? '/analysis?tab=days' : '/analysis?tab=trades')}
              className="gap-1 px-2"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </Button>
          )}
          <h1 className="text-xl font-semibold">
            {title} ({filtered.length})
          </h1>
        </div>
        <div className="grid grid-cols-2 items-center gap-2 md:flex md:flex-wrap md:justify-end">
          {/* Mobile: search + Sync share one full-width row. On md the wrapper
              dissolves (contents) and both join the flex row in their original
              positions via the order utilities. */}
          <div className="col-span-2 flex items-start gap-2 md:contents">
            <div className="relative min-w-0 flex-1 md:order-1 md:w-44 md:flex-none">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={symbolSearch}
                onChange={(e) => setSymbolSearchAndUrl(e.target.value)}
                placeholder="Symbol"
                className="h-8 pl-8 pr-8 uppercase"
                aria-label="Filter by symbol"
              />
              {symbolSearch && (
                <button
                  type="button"
                  onClick={() => setSymbolSearchAndUrl('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label="Clear symbol search"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowTotal((v) => !v)}
              aria-pressed={showTotal}
              className={`h-8 shrink-0 rounded px-3 text-xs font-medium transition-colors md:order-6 ${
                showTotal
                  ? 'bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              Total
            </button>
            <div className="shrink-0 md:order-5">
              <OverviewSyncButton />
            </div>
          </div>
          <div className="col-span-2 flex gap-1 md:order-2">
            {DATE_RANGES.map((r) => (
              <button
                key={r}
                onClick={() => selectRange(r)}
                className={`flex-1 rounded px-3 py-1 text-xs font-medium transition-colors md:flex-none ${
                  range === r
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
          <span className="hidden text-sm text-muted-foreground md:order-3 md:inline">View</span>
          <Select value={filter} onValueChange={(v) => setFilterAndUrl(v as OutcomeFilter)}>
            <SelectTrigger className="w-full md:order-4 md:w-[180px]">
              <SelectValue placeholder="Select view" />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="all">All Trades</SelectItem>
              <SelectItem value="open">Open Trades</SelectItem>
              <SelectItem value="lastweek">Last Week</SelectItem>
              <SelectItem value="lastmonth">Last Month</SelectItem>
              <SelectItem value="marked">Marked to Revisit</SelectItem>
              <SelectItem value="win">Winners</SelectItem>
              <SelectItem value="loss">Losers</SelectItem>
            </SelectContent>
          </Select>
          {/* Mobile-only sort for the card list, aligned beside the View
              select in the same grid row. Desktop sorts via table headers. */}
          <Select
            value={`${sortKey}:${sortDir}`}
            onValueChange={(v) => {
              const [key, dir] = v.split(':') as [SortKey, SortDir]
              setSortKey(key)
              setSortDir(dir)
            }}
          >
            <SelectTrigger className="w-full text-xs md:hidden" aria-label="Sort trades">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value="entryTime:desc">Entry · Newest first</SelectItem>
              <SelectItem value="entryTime:asc">Entry · Oldest first</SelectItem>
              <SelectItem value="exitTime:desc">Exit · Newest first</SelectItem>
              <SelectItem value="pnl:desc">P&amp;L · High to low</SelectItem>
              <SelectItem value="pnl:asc">P&amp;L · Low to high</SelectItem>
              <SelectItem value="pnlPct:desc">P&amp;L % · High to low</SelectItem>
              <SelectItem value="rMultiple:desc">R · High to low</SelectItem>
              <SelectItem value="rMultiple:asc">R · Low to high</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      {error && <div className="text-sm text-red-700">{error}</div>}

      {/* Mobile card list (below md): the full table is ~1500px wide, so on a
          phone the key numbers (P&L, R) sit several swipes off-screen. Each
          trade becomes a compact card with everything important visible at
          once; tapping it opens the same trade detail as the table row. */}
      <div className={`space-y-2 transition-opacity duration-150 md:hidden ${isPending ? 'opacity-50' : 'opacity-100'}`}>
        {filtered.length === 0 && (
          <div className="rounded-lg border py-10 text-center text-sm text-muted-foreground">
            No trades for this filter.
          </div>
        )}
        {sortedFiltered.map((t) => {
          const v = mobileTradeView(t)
          const params = new URLSearchParams(searchParamsString)
          params.set('view', filter)
          if (v.r != null) params.set('r', v.r.toFixed(4))
          const detailsHref = `/trades/${t.id}?${params.toString()}`
          return (
            <Link
              key={t.id}
              href={detailsHref}
              prefetch={false}
              scroll={false}
              onClick={() => {
                const container = getDashboardScrollContainer()
                window.sessionStorage.setItem(TRADES_LAST_URL_STORAGE_KEY, currentListUrl)
                window.sessionStorage.setItem(TRADES_LAST_SCROLL_STORAGE_KEY, String(container?.scrollTop ?? 0))
              }}
              className={`block rounded-lg border p-3 ${t.needsReview ? 'bg-amber-50/80' : 'bg-card'}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-base font-semibold">{t.symbol}</span>
                  <span className="rounded border px-1 py-px text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                    {t.side ?? '—'}
                  </span>
                  <OutcomeBadge outcome={t.outcome} />
                </div>
                <div className={`shrink-0 text-base font-semibold ${signedValueClass(v.displayPnl) || pnlClass(t.outcome)}`}>
                  {v.displayPnl != null ? `${v.displayPnl >= 0 ? '+' : ''}$${v.displayPnl.toFixed(2)}` : '—'}
                </div>
              </div>
              <div className="mt-1 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span className="flex items-center gap-1">
                  <LocalTime date={t.entryTime} className="font-mono" />
                  <span aria-hidden="true">→</span>
                  {v.isOpen ? (
                    <span>Open · {fmtHoldDuration(effectiveHoldTimeMin(t), t.holdDays)}</span>
                  ) : (
                    <LocalTime date={t.exitTime} dateOnly className="font-mono" />
                  )}
                </span>
                <span className={`font-medium ${signedValueClass(v.displayPct) || pnlClass(t.outcome)}`}>
                  {v.displayPct != null ? `${(v.displayPct * 100).toFixed(2)}%` : '—'}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span>
                  {formatShares(displayShares(t))} shares @ {fmtPrice(t.entryPrice)}
                </span>
                {v.r != null && (
                  <span>
                    R <span className={`font-medium ${signedValueClass(v.r)}`}>{v.r.toFixed(2)}</span>
                  </span>
                )}
                {!v.isOpen && (
                  <span>Hold {fmtHoldDuration(effectiveHoldTimeMin(t), t.holdDays)}</span>
                )}
                {v.isOpen && v.priceNow != null && <span>Now {fmtPrice(v.priceNow)}</span>}
                {v.isOpen && v.currentRisk != null && v.currentRisk > 0 && (
                  <span className="font-medium text-red-600">Risk ${v.currentRisk.toFixed(2)}</span>
                )}
                {t.setupTag && t.setupTag !== 'untagged' && (
                  <span className="capitalize">{t.setupTag}</span>
                )}
              </div>
            </Link>
          )
        })}
        {showTotal && filtered.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border bg-muted/40 px-3 py-2 text-sm">
            {totalSummaryText}
          </div>
        )}
      </div>

      <div className={`hidden rounded-lg border overflow-x-auto transition-opacity duration-150 md:block ${isPending ? 'opacity-50' : 'opacity-100'}`}>
        <Table className="min-w-full w-max">
          <TableHeader>
            <TableRow>
              {visibleColumnOrder.map((col) => {
                const rightAligned =
                  col === 'holdDays' ||
                  col === 'shares' ||
                  col === 'entryPrice' ||
                  col === 'pnl' ||
                  col === 'pnlPct' ||
                  col === 'initialAmount' ||
                  col === 'initialRisk' ||
                  col === 'initialRiskPct' ||
                  col === 'currentPrice' ||
                  col === 'currentAmount' ||
                  col === 'currentRemainShares' ||
                  col === 'rMultiple' ||
                  col === 'stopLoss' ||
                  col === 'currentStopLoss' ||
                  col === 'currentRisk' ||
                  col === 'currentRiskPct'
                const headerContent: Record<ColumnId, React.ReactNode> = {
                  symbol: sortableHeader('Symbol', 'symbol'),
                  side: sortableHeader('Side', 'side'),
                  entryTime: sortableHeader('Entry', 'entryTime'),
                  exitTime: sortableHeader('Exit', 'exitTime'),
                  holdDays: sortableHeader('Hold Days', 'holdDays'),
                  shares: sortableHeader('Shares', 'shares'),
                  entryPrice: sortableHeader('Entry $', 'entryPrice'),
                  pnl: sortableHeader('P&L', 'pnl'),
                  pnlPct: sortableHeader('P&L %', 'pnlPct'),
                  initialAmount: sortableHeader('Initial Amount', 'initialAmount'),
                  initialRisk: sortableHeader('Initial Risk', 'initialRisk'),
                  initialRiskPct: sortableHeader('Initial Risk %', 'initialRiskPct'),
                  currentPrice: sortableHeader('Current Price', 'currentPrice'),
                  currentAmount: sortableHeader('Current Amount', 'currentAmount'),
                  currentRemainShares: sortableHeader('Current Shares', 'currentRemainShares'),
                  rMultiple: sortableHeader('R Multiple', 'rMultiple'),
                  outcome: sortableHeader('Outcome', 'outcome'),
                  setupTag: 'Setup',
                  notes: 'Notes',
                  stopLoss: sortableHeader('Initial SL', 'stopLoss'),
                  currentStopLoss: sortableHeader('Current SL', 'currentStopLoss'),
                  currentRisk: sortableHeader('Current Risk $', 'currentRisk'),
                  currentRiskPct: sortableHeader('Acct Risk %', 'currentRiskPct'),
                }
                const safeHeaderContent = headerContent[col] ?? (
                  <span className="font-medium">{String(col)}</span>
                )
                return (
                  <TableHead
                    key={col}
                    draggable
                    onDragStart={() => setDraggingColumn(col)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => {
                      if (draggingColumn) moveColumn(draggingColumn, col)
                      setDraggingColumn(null)
                    }}
                    onDragEnd={() => setDraggingColumn(null)}
                    className={`${rightAligned ? 'text-right' : ''} ${col === 'symbol' ? 'w-px px-1' : ''} ${draggingColumn === col ? 'opacity-60' : ''}`}
                  >
                    {safeHeaderContent}
                  </TableHead>
                )
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.length === 0 && (
              <TableRow>
                <TableCell colSpan={visibleColumnOrder.length} className="py-10 text-center text-muted-foreground">
                  No trades for this filter.
                </TableCell>
              </TableRow>
            )}
            {sortedFiltered.map((t) => {
              const stopLossFirst = usesStopLossFirstSizing(t.entryTime)
              const draftInitialRisk =
                drafts[t.id]?.initialRisk
                ?? (stopLossFirst ? '' : riskAmountForTrade(addonTradeIds.has(t.id)).toFixed(2))
              const parsedDraftInitialRisk = draftInitialRisk.trim() === '' ? null : Number(draftInitialRisk)
              const stopLossDraftValue = stopLossDrafts[t.id] ?? t.stopLoss?.toFixed(2) ?? ''
              const parsedStopLossDraft = stopLossDraftValue !== '' ? Number(stopLossDraftValue) : null
              const currentStopLossDraftValue = currentStopLossDrafts[t.id] ?? (t.currentStopLoss ?? t.stopLoss)?.toFixed(2) ?? ''
              const parsedCurrentStopLossDraft = currentStopLossDraftValue !== '' ? Number(currentStopLossDraftValue) : null
              const effectiveInitialStopLoss = stopLossFirst
                ? (parsedStopLossDraft != null && Number.isFinite(parsedStopLossDraft) && parsedStopLossDraft > 0
                    ? parsedStopLossDraft
                    : t.stopLoss)
                : (parsedDraftInitialRisk != null && Number.isFinite(parsedDraftInitialRisk)
                    ? suggestedStopLossFromRisk(t.side, t.entryPrice, riskShares(t), parsedDraftInitialRisk)
                    : t.stopLoss)
              const currentStopLoss = parsedCurrentStopLossDraft != null && Number.isFinite(parsedCurrentStopLossDraft) && parsedCurrentStopLossDraft > 0
                ? parsedCurrentStopLossDraft
                : t.currentStopLoss ?? effectiveInitialStopLoss
              const stopLossForCurrentRisk = currentStopLoss
              const isMarkedForReview = t.needsReview

              return (
              <TableRow
                key={t.id}
                className={isMarkedForReview ? 'bg-amber-50/80 hover:bg-amber-100/80' : 'hover:bg-muted/40'}
              >
                {visibleColumnOrder.map((col) => {
                  const tableR = computedR(t, effectiveInitialStopLoss) ?? t.rMultiple
                  const detailsHref = `/trades/${t.id}?${(() => {
                    const params = new URLSearchParams(searchParamsString)
                    params.set('view', filter)
                    if (tableR != null) params.set('r', tableR.toFixed(4))
                    return params.toString()
                  })()}`
                  if (col === 'symbol') {
                    return (
                      <TableCell key={col} className="group/sym relative w-px px-1 font-medium">
                        <Link
                          href={detailsHref}
                          prefetch={false}
                          scroll={false}
                          className="underline-offset-4 hover:underline"
                          onClick={() => {
                            const container = getDashboardScrollContainer()
                            window.sessionStorage.setItem(TRADES_LAST_URL_STORAGE_KEY, currentListUrl)
                            window.sessionStorage.setItem(TRADES_LAST_SCROLL_STORAGE_KEY, String(container?.scrollTop ?? 0))
                          }}
                        >
                          {t.symbol}
                        </Link>
                        <button
                          onClick={() => deleteTrade(t.id)}
                          className="invisible absolute left-full top-1/2 z-10 -ml-1 -translate-y-1/2 rounded bg-background p-0.5 text-muted-foreground shadow-sm hover:text-destructive group-hover/sym:visible"
                          title="Delete trade"
                          aria-label={`Delete ${t.symbol} trade`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </TableCell>
                    )
                  }
                  if (col === 'side') return <TableCell key={col} className="capitalize">{t.side ?? '—'}</TableCell>
                  if (col === 'entryTime') return <TableCell key={col}><LocalTime date={t.entryTime} className="font-mono text-xs text-muted-foreground" /></TableCell>
                  if (col === 'exitTime') return <TableCell key={col}><LocalTime date={t.exitTime} dateOnly className="font-mono text-xs text-muted-foreground" /></TableCell>
                  if (col === 'holdDays') return <TableCell key={col} className="text-right">{fmtHoldDuration(effectiveHoldTimeMin(t), t.holdDays)}</TableCell>
                  if (col === 'shares') return <TableCell key={col} className="text-right">{formatShares(displayShares(t))}</TableCell>
                  if (col === 'entryPrice') return <TableCell key={col} className="text-right">{fmtPrice(t.entryPrice)}</TableCell>
                  if (col === 'pnl') {
                    const isOpen = t.exitTime == null || t.outcome === 'open'
                    let displayPnl: number | null = t.pnl
                    if (isOpen) {
                      const win = currentWin(t)
                      if (win != null) displayPnl = win
                    }
                    return <TableCell key={col} className={`text-right font-medium ${signedValueClass(displayPnl) || pnlClass(t.outcome)}`}>{displayPnl != null ? `${displayPnl >= 0 ? '+' : ''}$${displayPnl.toFixed(2)}` : '—'}</TableCell>
                  }
                  if (col === 'pnlPct') {
                    const isOpen = t.exitTime == null || t.outcome === 'open'
                    let displayPct: number | null = isOpen ? null : t.pnlPct
                    if (isOpen) {
                      const price = currentPrice(t)
                      if (t.entryPrice != null && price != null && t.entryPrice > 0) {
                        displayPct = t.side === 'long' ? (price - t.entryPrice) / t.entryPrice : (t.entryPrice - price) / t.entryPrice
                      }
                    }
                    return <TableCell key={col} className={`text-right ${signedValueClass(displayPct) || pnlClass(t.outcome)}`}>{displayPct != null ? `${(displayPct * 100).toFixed(2)}%` : '—'}</TableCell>
                  }
                  if (col === 'initialAmount') return <TableCell key={col} className="text-right">{initialAmount(t) != null ? fmtMoney(initialAmount(t) as number) : '—'}</TableCell>
                  if (col === 'initialRisk') {
                    if (stopLossFirst) {
                      const calculatedRisk = initialRisk(t, effectiveInitialStopLoss)
                      return (
                        <TableCell key={col} className="text-right">
                          <input
                            className="h-8 w-[92px] rounded-md border bg-muted/30 px-2 text-right text-xs text-muted-foreground"
                            value={calculatedRisk != null ? calculatedRisk.toFixed(2) : ''}
                            readOnly
                            tabIndex={-1}
                            aria-label="Calculated initial risk"
                          />
                        </TableCell>
                      )
                    }
                    return (
                      <TableCell key={col} className="text-right">
                        <input
                          className="h-8 w-[92px] rounded-md border px-2 text-right text-xs"
                          value={draftInitialRisk}
                          onChange={(e) => updateDraft(t.id, 'initialRisk', e.target.value)}
                          placeholder="Initial risk"
                          inputMode="decimal"
                        />
                      </TableCell>
                    )
                  }
                  if (col === 'initialRiskPct') return <TableCell key={col} className="text-right">{initialRiskPct(t, effectiveInitialStopLoss) != null ? `${initialRiskPct(t, effectiveInitialStopLoss)?.toFixed(2)}%` : '—'}</TableCell>
                  if (col === 'currentPrice') return <TableCell key={col} className="text-right">{currentPrice(t) != null ? fmtPrice(currentPrice(t) as number) : '—'}</TableCell>
                  if (col === 'currentAmount') return <TableCell key={col} className="text-right">{currentAmount(t) != null ? fmtMoney(currentAmount(t) as number) : '—'}</TableCell>
                  if (col === 'currentRemainShares') return <TableCell key={col} className="text-right">{formatShares(currentRemainShares(t))}</TableCell>
                  if (col === 'stopLoss') {
                    return (
                      <TableCell key={col} className="text-right">
                        <input
                          className="h-8 w-[92px] rounded-md border px-2 text-right text-xs"
                          value={stopLossDraftValue}
                          onChange={(e) => {
                            const v = e.target.value
                            setStopLossDrafts((prev) => ({ ...prev, [t.id]: v }))
                            if (t.currentStopLoss == null) {
                              setCurrentStopLossDrafts((prev) => ({ ...prev, [t.id]: v }))
                            }
                          }}
                          onBlur={(e) => commitInitialStopLoss(t.id, e.currentTarget.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                          placeholder="0.00"
                          inputMode="decimal"
                        />
                      </TableCell>
                    )
                  }
                  if (col === 'currentStopLoss') {
                    return (
                      <TableCell key={col} className="text-right">
                        <input
                          className="h-8 w-[92px] rounded-md border px-2 text-right text-xs"
                          value={currentStopLossDraftValue}
                          onChange={(e) => setCurrentStopLossDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))}
                          onBlur={(e) => commitCurrentStopLoss(t.id, e.currentTarget.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
                          placeholder="0.00"
                          inputMode="decimal"
                        />
                      </TableCell>
                    )
                  }
                  if (col === 'currentRisk') {
                    const risk = computeCurrentRisk(t, stopLossForCurrentRisk)
                    return (
                      <TableCell key={col} className={`text-right font-medium ${risk != null && risk > 0 ? 'text-red-600' : 'text-muted-foreground'}`}>
                        {risk != null ? `$${risk.toFixed(2)}` : '—'}
                      </TableCell>
                    )
                  }
                  if (col === 'currentRiskPct') {
                    const pct = computeCurrentRiskPct(t, stopLossForCurrentRisk)
                    return (
                      <TableCell key={col} className={`text-right font-medium ${pct != null && pct > 0 ? 'text-red-600' : 'text-muted-foreground'}`}>
                        {pct != null ? `${pct.toFixed(2)}%` : '—'}
                      </TableCell>
                    )
                  }
                  if (col === 'rMultiple') {
                    const r = computedR(t, effectiveInitialStopLoss) ?? t.rMultiple
                    const rClass = signedValueClass(r)
                    return (
                      <TableCell key={col} className={`text-right font-medium ${rClass}`}>
                        {r != null ? r.toFixed(2) : '—'}
                      </TableCell>
                    )
                  }
                  if (col === 'outcome') return <TableCell key={col}><OutcomeBadge outcome={t.outcome} /></TableCell>
                  if (col === 'setupTag') {
                    return (
                      <TableCell key={col}>
                        <select
                          className="h-8 w-[110px] rounded-md border px-2 text-xs bg-background"
                          value={drafts[t.id]?.setupTag ?? t.setupTag}
                          onChange={(e) => updateDraft(t.id, 'setupTag', e.target.value)}
                        >
                          <option value="untagged">None</option>
                          <option value="pullback">Pullback</option>
                          <option value="breakout">Breakout</option>
                        </select>
                      </TableCell>
                    )
                  }
                  return (
                    <TableCell key={col}>
                      <TradeNotesInput
                        value={drafts[t.id]?.notes ?? t.notes ?? ''}
                        onCommit={(value) => updateDraft(t.id, 'notes', value)}
                      />
                    </TableCell>
                  )
                })}
              </TableRow>
            )})}
            {showTotal && filtered.length > 0 && (
              <TableRow className="bg-muted/40 hover:bg-muted/40">
                <TableCell colSpan={visibleColumnOrder.length} className="py-2">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                    {totalSummaryText}
                  </div>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
