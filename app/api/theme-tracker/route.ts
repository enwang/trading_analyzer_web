import { NextResponse } from 'next/server'
import { fetchThemeQuotes, type ThemeQuote } from '@/lib/theme-tracker'

export const dynamic = 'force-dynamic'

// Short server-side cache so the page's 60s auto-refresh (and multiple open
// tabs) don't hammer Yahoo with a chart request per theme per poll.
const CACHE_TTL_MS = 60_000

let cache: { at: number; themes: ThemeQuote[] } | null = null
let inflight: Promise<ThemeQuote[]> | null = null

async function getThemes(): Promise<ThemeQuote[]> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.themes
  if (!inflight) {
    inflight = fetchThemeQuotes()
      .then((themes) => {
        // Only cache a usable result; an all-null response (e.g. Yahoo
        // throttling) should heal on the next poll, not stick for the TTL.
        if (themes.some((t) => t.today != null)) {
          cache = { at: Date.now(), themes }
        }
        return themes
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

export async function GET() {
  const themes = await getThemes()
  return NextResponse.json(
    { themes, updatedAt: new Date(cache?.at ?? Date.now()).toISOString() },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}
