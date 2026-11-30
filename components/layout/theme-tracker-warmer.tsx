'use client'

import { useEffect } from 'react'
import { normalizeThemeQuotes, writeThemeCache } from '@/lib/theme-cache'

// Warms the Theme Tracker cache while Wilson is on any dashboard page, so
// opening the Themes tab renders instantly from localStorage instead of
// waiting on the live Yahoo fetch. One fire-and-forget request per shell
// mount, deferred to idle so it never competes with the current page; the
// API's own 60s server cache keeps the cost negligible.
export function ThemeTrackerWarmer() {
  useEffect(() => {
    let cancelled = false
    const warm = () => {
      fetch('/api/theme-tracker', { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (cancelled || !data) return
          const themes = normalizeThemeQuotes(data.themes)
          // Don't cache an all-null response (e.g. Yahoo throttling).
          if (themes && themes.some((t) => t.today != null)) {
            writeThemeCache(themes, data.updatedAt)
          }
        })
        .catch(() => {})
    }
    const ric = window.requestIdleCallback as
      | ((cb: () => void, opts?: { timeout: number }) => number)
      | undefined
    if (ric) {
      const id = ric(warm, { timeout: 3000 })
      return () => {
        cancelled = true
        window.cancelIdleCallback(id)
      }
    }
    const id = setTimeout(warm, 1000)
    return () => {
      cancelled = true
      clearTimeout(id)
    }
  }, [])

  return null
}
