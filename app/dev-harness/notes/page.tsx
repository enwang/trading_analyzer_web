import { notFound } from 'next/navigation'
import { TradingNotesEditor } from '@/components/notes/trading-notes-editor'

export const dynamic = 'force-dynamic'

export default function DevHarnessNotesPage() {
  if (process.env.ENABLE_DEV_HARNESS !== '1') notFound()
  return (
    <main className="mx-auto max-w-5xl p-4 md:p-6">
      <TradingNotesEditor
        initialUpdatedAt={null}
        initialNotes={{
          entryRules: '<p>Example trade https://trading-analyzer-web.vercel.app/trades/944fd1bb-3b6a-4c78-bc1e-74844a3b6c0a</p>',
          sellRules: '',
          reviewNotes: '',
        }}
      />
    </main>
  )
}
