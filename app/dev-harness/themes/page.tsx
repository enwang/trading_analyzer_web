import { notFound } from 'next/navigation'
import { ThemeTracker } from '@/components/themes/theme-tracker'

// Dev-only harness: renders the Theme Tracker page composition so it can be
// screenshot-tested without logging in. Disabled unless ENABLE_DEV_HARNESS=1
// is set in the server environment (never set on Vercel), in which case it
// 404s.
export const dynamic = 'force-dynamic'

export default function DevHarnessThemesPage() {
  if (process.env.ENABLE_DEV_HARNESS !== '1') notFound()

  return (
    <div className="min-h-screen bg-background p-4 text-foreground md:p-6">
      <ThemeTracker />
    </div>
  )
}
