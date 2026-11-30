// Client-side cache for the Theme Tracker list, shared by the /themes page
// (instant render on open) and the dashboard-shell warmer (fills the cache
// while Wilson is on other pages). The last successful /api/theme-tracker
// response is kept in localStorage; the page renders it immediately and the
// normal background refresh replaces it with fresh data.

import type { ThemeQuote } from '@/lib/theme-tracker'

export interface ThemeCache {
  themes: ThemeQuote[]
  updatedAt: string
}

const CACHE_KEY = 'theme-tracker-cache-v1'

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Coerce untrusted input (API payloads, older cache entries) into full
// ThemeQuote rows. Fields a stale cache predates — e.g. m1 and ytd, added
// after the cache shipped — come out as null and are filled in by the next
// refresh.
export function normalizeThemeQuotes(input: unknown): ThemeQuote[] | null {
  if (!Array.isArray(input)) return null
  const themes: ThemeQuote[] = []
  for (const row of input) {
    if (!row || typeof row !== 'object') return null
    const r = row as Record<string, unknown>
    if (typeof r.name !== 'string' || typeof r.ticker !== 'string') return null
    themes.push({
      name: r.name,
      ticker: r.ticker,
      price: numOrNull(r.price),
      today: numOrNull(r.today),
      w1: numOrNull(r.w1),
      m1: numOrNull(r.m1),
      ytd: numOrNull(r.ytd),
    })
  }
  return themes.length > 0 ? themes : null
}

export function readThemeCache(): ThemeCache | null {
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const themes = normalizeThemeQuotes(parsed?.themes)
    if (!themes) return null
    return {
      themes,
      updatedAt:
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : new Date(0).toISOString(),
    }
  } catch {
    return null
  }
}

export function writeThemeCache(themes: ThemeQuote[], updatedAt: string): void {
  try {
    window.localStorage.setItem(
      CACHE_KEY,
      JSON.stringify({ themes, updatedAt })
    )
  } catch {
    // Storage full/blocked — the page still works, just without the cache.
  }
}
