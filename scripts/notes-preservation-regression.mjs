/**
 * Regression tests for notes, needs_review, and setup_tag preservation during
 * sync/upload. Mirrors the exact preserveManualFields logic in all three routes:
 *   app/api/cron/sync/route.ts
 *   app/api/ibkr/fetch/route.ts
 *   app/api/trades/upload/route.ts
 *
 * Root incident: a database restore wiped all notes and needs_review flags.
 * The snapshot system (createTradeSnapshot) provides recovery. These tests
 * guard the sync-side preservation so a normal sync never strips the data.
 */

import { reconcileRefreshedDrafts } from '../lib/trades.ts'
import { linkifyBareUrlsInHtml, splitTextByUrls } from '../lib/trading-notes-links.ts'

function fail(message) {
  console.error(`notes-preservation-regression: FAIL — ${message}`)
  process.exit(1)
}

function usesStopLossFirstSizing(entryTime) {
  if (!entryTime) return false
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(entryTime)) >= '2026-08-31'
}

// ---------------------------------------------------------------------------
// Exact replica of the preserveManualFields logic used in all three routes.
// Update this if the route logic changes.
// ---------------------------------------------------------------------------
function preserveManualFields(newRows, existingRows) {
  const normalizeTs = (t) => t ? t.slice(0, 19) : ''

  const openRowsBySymbol = new Map()
  const allRowsBySymbol = new Map()
  for (const existing of existingRows) {
    const allList = allRowsBySymbol.get(existing.symbol) ?? []
    allList.push(existing)
    allRowsBySymbol.set(existing.symbol, allList)
    if (existing.exit_time != null) continue
    const list = openRowsBySymbol.get(existing.symbol) ?? []
    list.push(existing)
    openRowsBySymbol.set(existing.symbol, list)
  }

  const byKey = new Map(
    existingRows.map(r => {
      const key = r.exit_time
        ? `${r.symbol}|${normalizeTs(r.entry_time)}|${normalizeTs(r.exit_time)}`
        : `${r.symbol}|${normalizeTs(r.entry_time)}`
      return [key, r]
    })
  )

  for (const row of newRows) {
    const key = row.exit_time
      ? `${row.symbol}|${normalizeTs(row.entry_time)}|${normalizeTs(row.exit_time)}`
      : `${row.symbol}|${normalizeTs(row.entry_time)}`
    const exactExisting = byKey.get(key)
    const symbolOpenRows = openRowsBySymbol.get(row.symbol) ?? []
    const existing = exactExisting ?? (
      row.exit_time == null &&
      !usesStopLossFirstSizing(row.entry_time) &&
      symbolOpenRows.length === 1
        ? symbolOpenRows[0]
        : null
    )
    if (row.exit_time != null) row.current_stop_loss = null
    if (!existing) continue
    if (row.setup_tag === 'untagged' && existing.setup_tag) row.setup_tag = existing.setup_tag
    if (!row.notes && existing.notes) row.notes = existing.notes
    if (!row.needs_review && existing.needs_review) row.needs_review = existing.needs_review
    if (row.stop_loss == null && existing.stop_loss != null) row.stop_loss = existing.stop_loss
    if (row.exit_time == null && row.current_stop_loss == null && existing.current_stop_loss != null) {
      row.current_stop_loss = existing.current_stop_loss
    }
    if (existing.stop_loss_locked) row.stop_loss_locked = true
    if (row.r_multiple == null && existing.r_multiple != null) row.r_multiple = existing.r_multiple
  }

  // Safety net: search ALL rows (open and closed) for stop_loss_locked.
  // A partial exit can move a locked row from open → closed, and then the
  // key-matching loop above won't find it. Without this, the lock is silently lost.
  for (const row of newRows) {
    if (row.exit_time != null) continue
    if (row.stop_loss_locked) continue
    const allSymbolRows = usesStopLossFirstSizing(row.entry_time)
      ? (allRowsBySymbol.get(row.symbol) ?? []).filter(
          r => normalizeTs(r.entry_time) === normalizeTs(row.entry_time)
        )
      : allRowsBySymbol.get(row.symbol) ?? []
    const lockedRow = allSymbolRows.find(r => r.stop_loss_locked)
    if (lockedRow) {
      row.stop_loss_locked = true
      if (row.stop_loss == null && lockedRow.stop_loss != null) row.stop_loss = lockedRow.stop_loss
    }
  }

  // Closing a position replaces the previous open row with a closed row. If the
  // parser's closed-row key does not match the open DB key exactly, preserve
  // manual risk fields from the one open row that is being replaced.
  for (const row of newRows) {
    const openSymbolRows = openRowsBySymbol.get(row.symbol) ?? []
    const candidateOpenRows = usesStopLossFirstSizing(row.entry_time)
      ? openSymbolRows.filter(r => normalizeTs(r.entry_time) === normalizeTs(row.entry_time))
      : openSymbolRows
    if (row.exit_time != null && candidateOpenRows.length !== 1) continue
    const rowWithStopLoss = row.stop_loss == null
      ? candidateOpenRows.find(r => r.stop_loss != null)
      : null
    if (rowWithStopLoss) {
      row.stop_loss = rowWithStopLoss.stop_loss
      if (rowWithStopLoss.stop_loss_locked) row.stop_loss_locked = true
      if (row.initial_risk_amount == null && rowWithStopLoss.initial_risk_amount != null) {
        row.initial_risk_amount = rowWithStopLoss.initial_risk_amount
      }
    }
    if (row.exit_time == null && row.current_stop_loss == null) {
      const rowWithCurrentStopLoss = candidateOpenRows.find(r => r.current_stop_loss != null)
      if (rowWithCurrentStopLoss) row.current_stop_loss = rowWithCurrentStopLoss.current_stop_loss
    }
  }

  return newRows
}

function fresh(overrides = {}) {
  return {
    symbol: 'TEST',
    entry_time: '2026-01-10T14:00:00.000Z',
    exit_time: '2026-01-15T20:00:00.000Z',
    stop_loss: null,
    current_stop_loss: null,
    r_multiple: null,
    setup_tag: 'untagged',
    notes: null,
    needs_review: false,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// 1. Closed trade: notes preserved via exact symbol|entry|exit key
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'FSLY', entry_time: '2026-03-09T13:48:24.000Z', exit_time: '2026-04-10T14:26:43.000Z',
      stop_loss: null, r_multiple: null, setup_tag: 'breakout',
      notes: 'wrong 4/10 exit price, should have moved stop to low of 4/9',
      needs_review: true },
  ]
  const rows = [fresh({ symbol: 'FSLY', entry_time: '2026-03-09T13:48:24.000Z', exit_time: '2026-04-10T14:26:43.000Z', setup_tag: 'breakout' })]
  preserveManualFields(rows, existing)
  if (!rows[0].notes) fail('closed trade: notes not preserved via exact key match')
  if (!rows[0].needs_review) fail('closed trade: needs_review not preserved via exact key match')
  if (rows[0].setup_tag !== 'breakout') fail('closed trade: setup_tag not preserved')
}

// ---------------------------------------------------------------------------
// 2. Closed trade: needs_review=true preserved even when notes is empty
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'CAR', entry_time: '2026-04-21T23:35:09.000Z', exit_time: '2026-04-22T15:34:27.000Z',
      stop_loss: null, r_multiple: null, setup_tag: 'momentum',
      notes: null, needs_review: true },
  ]
  const rows = [fresh({ symbol: 'CAR', entry_time: '2026-04-21T23:35:09.000Z', exit_time: '2026-04-22T15:34:27.000Z', setup_tag: 'momentum' })]
  preserveManualFields(rows, existing)
  if (!rows[0].needs_review) fail('closed trade: needs_review=true (no notes) not preserved')
}

// ---------------------------------------------------------------------------
// 3. Open trade: exact entry_time match — notes and needs_review preserved
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'DELL', entry_time: '2026-04-01T19:47:45.000Z', exit_time: null,
      stop_loss: 177.00, r_multiple: null, setup_tag: 'breakout',
      notes: '177 stop loss on 2nd exit is unlucky, use more buffer',
      needs_review: false },
  ]
  const rows = [fresh({ symbol: 'DELL', entry_time: '2026-04-01T19:47:45.000Z', exit_time: null })]
  preserveManualFields(rows, existing)
  if (!rows[0].notes) fail('open trade (exact match): notes not preserved')
  if (rows[0].stop_loss !== 177.00) fail('open trade (exact match): stop_loss not preserved')
}

// ---------------------------------------------------------------------------
// 4. Open trade: entry_time off by 1 second (XML openDateTime ≠ DB stored),
//    single DB row → fallback preserves notes and needs_review
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'GSAT', entry_time: '2026-04-14T14:00:00.000Z', exit_time: null,
      stop_loss: 77.77, r_multiple: null, setup_tag: 'momentum',
      notes: 'adding to position at breakout', needs_review: true },
  ]
  // Incoming row has entry_time one second later (from XML openDateTime field)
  const rows = [fresh({ symbol: 'GSAT', entry_time: '2026-04-14T14:00:01.000Z', exit_time: null })]
  preserveManualFields(rows, existing)
  if (!rows[0].notes) fail('open trade (1s mismatch, single row): notes not preserved via fallback')
  if (!rows[0].needs_review) fail('open trade (1s mismatch, single row): needs_review not preserved via fallback')
  if (rows[0].stop_loss !== 77.77) fail('open trade (1s mismatch, single row): stop_loss not preserved via fallback')
  if (rows[0].setup_tag !== 'momentum') fail('open trade (1s mismatch, single row): setup_tag not preserved via fallback')
}

// ---------------------------------------------------------------------------
// 5. Open trade: MULTIPLE existing open rows for same symbol → no fallback.
//    Neither row's metadata propagates when entry_time mismatches both.
//    This is expected: ambiguous which row owns the metadata.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'TSLA', entry_time: '2026-04-01T14:00:00.000Z', exit_time: null,
      stop_loss: 220.00, r_multiple: null, setup_tag: 'breakout',
      notes: 'initial lot', needs_review: false },
    { symbol: 'TSLA', entry_time: '2026-04-02T15:30:00.000Z', exit_time: null,
      stop_loss: 218.00, r_multiple: null, setup_tag: 'breakout',
      notes: 'add-on lot', needs_review: false },
  ]
  // New row from XML — entry_time doesn't match either DB row
  const rows = [fresh({ symbol: 'TSLA', entry_time: '2026-04-01T14:00:01.000Z', exit_time: null })]
  preserveManualFields(rows, existing)
  // No fallback when multiple open rows exist — this is documented behavior
  if (rows[0].notes) fail('open trade (multiple rows, mismatch): should NOT carry over notes when ambiguous')
}

// ---------------------------------------------------------------------------
// 6. Existing notes do NOT overwrite notes the new row already has.
//    User may have updated notes in the DB since last parse.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'SLV', entry_time: '2026-01-30T16:08:32.000Z', exit_time: '2026-02-02T17:10:34.000Z',
      stop_loss: null, r_multiple: null, setup_tag: 'short',
      notes: 'old note from DB', needs_review: false },
  ]
  const rows = [fresh({ symbol: 'SLV', entry_time: '2026-01-30T16:08:32.000Z', exit_time: '2026-02-02T17:10:34.000Z',
    notes: 'new note already set on incoming row' })]
  preserveManualFields(rows, existing)
  if (rows[0].notes !== 'new note already set on incoming row') {
    fail('should not overwrite notes that the incoming row already has')
  }
}

// ---------------------------------------------------------------------------
// 7. New row has needs_review=true → existing needs_review=false does NOT
//    overwrite it. (Preserving a review flag the user just set.)
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'PRIM', entry_time: '2026-01-09T15:17:07.000Z', exit_time: '2026-02-04T17:31:20.000Z',
      stop_loss: null, r_multiple: null, setup_tag: 'untagged',
      notes: null, needs_review: false },
  ]
  const rows = [fresh({ symbol: 'PRIM', entry_time: '2026-01-09T15:17:07.000Z', exit_time: '2026-02-04T17:31:20.000Z',
    needs_review: true })]
  preserveManualFields(rows, existing)
  if (!rows[0].needs_review) fail('incoming needs_review=true should not be overwritten by existing=false')
}

// ---------------------------------------------------------------------------
// 8. Trade not in existingRows → fields stay as parsed (no crash, no bleed)
// ---------------------------------------------------------------------------
{
  const rows = [fresh({ symbol: 'NEW', entry_time: '2026-05-01T14:00:00.000Z', exit_time: '2026-05-02T14:00:00.000Z' })]
  preserveManualFields(rows, [])
  if (rows[0].notes !== null) fail('brand new trade should have null notes after preserve pass')
  if (rows[0].needs_review !== false) fail('brand new trade should have needs_review=false after preserve pass')
}

// ---------------------------------------------------------------------------
// 9. stop_loss_locked safety net: locked row is CLOSED (partial exit moved it
//    from open → closed). New open row from parser has a different key, so the
//    main loop doesn't match. Safety net must carry the lock via allRowsBySymbol.
//    Root incident: COHR / ARM / ORCL stop losses wiped by manual sync because
//    the safety net only searched openRowsBySymbol, missing the closed locked row.
// ---------------------------------------------------------------------------
{
  const existing = [
    // The locked row is now CLOSED (e.g., a partial exit was recorded with an exit_time)
    { symbol: 'ARM', entry_time: '2026-05-01T14:00:00.000Z', exit_time: '2026-05-15T18:00:00.000Z',
      stop_loss: 125.50, stop_loss_locked: true, r_multiple: null, setup_tag: 'breakout',
      notes: null, needs_review: false },
  ]
  // New incoming open row — key won't match the closed DB row
  const rows = [{ ...fresh({ symbol: 'ARM', entry_time: '2026-05-20T14:00:00.000Z', exit_time: null }),
    stop_loss: null, stop_loss_locked: false }]
  preserveManualFields(rows, existing)
  if (!rows[0].stop_loss_locked) fail('stop_loss_locked safety net: lock not carried from closed row to new open row')
  if (rows[0].stop_loss !== 125.50) fail(`stop_loss_locked safety net: stop_loss not carried from closed row, got ${rows[0].stop_loss}`)
}

// ---------------------------------------------------------------------------
// 10. stop_loss_locked safety net: when the lock IS carried via the main loop
//     (exact key match on an open row), the safety net should not double-apply.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'ORCL', entry_time: '2026-05-10T14:00:00.000Z', exit_time: null,
      stop_loss: 175.00, stop_loss_locked: true, r_multiple: null, setup_tag: 'momentum',
      notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'ORCL', entry_time: '2026-05-10T14:00:00.000Z', exit_time: null }),
    stop_loss: null, stop_loss_locked: false }]
  preserveManualFields(rows, existing)
  if (!rows[0].stop_loss_locked) fail('stop_loss_locked: lock not preserved via exact key match on open row')
  if (rows[0].stop_loss !== 175.00) fail(`stop_loss_locked: stop_loss not preserved via exact key match, got ${rows[0].stop_loss}`)
}

// ---------------------------------------------------------------------------
// 11. Position close: previous open row's stop_loss is carried to incoming
//     closed row when the closed-row key differs from the open DB key.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'CRCL', entry_time: '2026-09-09T19:56:03.000Z', exit_time: null,
      stop_loss: 89.48, stop_loss_locked: true, initial_risk_amount: 1825,
      r_multiple: null, setup_tag: 'untagged', notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'CRCL', entry_time: '2026-09-09T19:56:03.000Z', exit_time: '2026-09-11T15:51:38.000Z' }),
    stop_loss: null, stop_loss_locked: false, initial_risk_amount: null }]
  preserveManualFields(rows, existing)
  if (rows[0].stop_loss !== 89.48) fail(`closed replacement row: stop_loss not preserved, got ${rows[0].stop_loss}`)
  if (!rows[0].stop_loss_locked) fail('closed replacement row: stop_loss_locked not preserved')
  if (rows[0].initial_risk_amount !== 1825) fail(`closed replacement row: initial_risk_amount not preserved, got ${rows[0].initial_risk_amount}`)
}

// ---------------------------------------------------------------------------
// 12. New stop-loss-first trade close: an older open row for the same symbol
//     must not leak stale $2000-risk stop loss into a separate new trade.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'SPCX', entry_time: '2026-08-25T14:00:00.000Z', exit_time: null,
      stop_loss: 135.51, stop_loss_locked: true, initial_risk_amount: 2000,
      r_multiple: null, setup_tag: 'untagged', notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'SPCX', entry_time: '2026-09-15T14:01:30.000Z', exit_time: '2026-09-15T16:11:24.000Z' }),
    stop_loss: null, stop_loss_locked: false, initial_risk_amount: null }]
  preserveManualFields(rows, existing)
  if (rows[0].stop_loss != null) fail(`new-rule closed trade inherited stale stop_loss ${rows[0].stop_loss}`)
  if (rows[0].stop_loss_locked) fail('new-rule closed trade inherited stale stop_loss_locked')
  if (rows[0].initial_risk_amount != null) fail(`new-rule closed trade inherited stale initial_risk_amount ${rows[0].initial_risk_amount}`)
}

// ---------------------------------------------------------------------------
// 13. New stop-loss-first open add-on must not inherit risk fields from an
//     older open lot for the same symbol.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'SNDK', entry_time: '2026-09-11T14:16:41.000Z', exit_time: null,
      stop_loss: 1616, stop_loss_locked: true, initial_risk_amount: 1100,
      r_multiple: null, setup_tag: 'untagged', notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'SNDK', entry_time: '2026-09-16T19:51:44.000Z', exit_time: null }),
    stop_loss: null, stop_loss_locked: false, initial_risk_amount: null }]
  preserveManualFields(rows, existing)
  if (rows[0].stop_loss != null) fail(`new-rule open add-on inherited stale stop_loss ${rows[0].stop_loss}`)
  if (rows[0].stop_loss_locked) fail('new-rule open add-on inherited stale stop_loss_locked')
  if (rows[0].initial_risk_amount != null) fail(`new-rule open add-on inherited stale initial_risk_amount ${rows[0].initial_risk_amount}`)
}

// ---------------------------------------------------------------------------
// 14. Current SL belongs to the exact open trade and survives a sync refresh.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'SNDK', entry_time: '2026-09-23T19:18:29.000Z', exit_time: null,
      stop_loss: 1803, current_stop_loss: 1810, stop_loss_locked: true,
      initial_risk_amount: 462.75, r_multiple: null, setup_tag: 'untagged', notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'SNDK', entry_time: '2026-09-23T19:18:29.000Z', exit_time: null }),
    stop_loss: null, current_stop_loss: null, stop_loss_locked: false }]
  preserveManualFields(rows, existing)
  if (rows[0].current_stop_loss !== 1810) fail(`exact open trade lost current_stop_loss, got ${rows[0].current_stop_loss}`)
}

// ---------------------------------------------------------------------------
// 15. Current SL is live-position state and must never persist on closed rows.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'SNDK', entry_time: '2026-09-16T19:51:44.000Z', exit_time: '2026-09-17T19:21:03.000Z',
      stop_loss: 1504, current_stop_loss: 1549.4, stop_loss_locked: true,
      initial_risk_amount: 850, r_multiple: null, setup_tag: 'untagged', notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'SNDK', entry_time: '2026-09-16T19:51:44.000Z', exit_time: '2026-09-17T19:21:03.000Z' }),
    current_stop_loss: 1549.4 }]
  preserveManualFields(rows, existing)
  if (rows[0].current_stop_loss != null) fail(`closed trade retained current_stop_loss ${rows[0].current_stop_loss}`)
}

// ---------------------------------------------------------------------------
// 16. Closing a legacy position may inherit its Initial SL, but never Current SL.
// ---------------------------------------------------------------------------
{
  const existing = [
    { symbol: 'LEGACY', entry_time: '2026-08-01T14:00:00.000Z', exit_time: null,
      stop_loss: 95, current_stop_loss: 105, stop_loss_locked: true,
      initial_risk_amount: 2000, r_multiple: null, setup_tag: 'untagged', notes: null, needs_review: false },
  ]
  const rows = [{ ...fresh({ symbol: 'LEGACY', entry_time: '2026-08-01T14:00:00.000Z', exit_time: '2026-08-10T14:00:00.000Z' }),
    stop_loss: null, current_stop_loss: null, stop_loss_locked: false }]
  preserveManualFields(rows, existing)
  if (rows[0].stop_loss !== 95) fail(`legacy close did not inherit initial stop_loss, got ${rows[0].stop_loss}`)
  if (rows[0].current_stop_loss != null) fail(`legacy close inherited current_stop_loss ${rows[0].current_stop_loss}`)
}

// ---------------------------------------------------------------------------
// 17. Returning to Trades adopts refreshed notes without clobbering edits.
// ---------------------------------------------------------------------------
{
  const equal = (a, b) => a.notes === b.notes
  const clean = reconcileRefreshedDrafts(
    { t1: { notes: '' } },
    { t1: { notes: '' } },
    { t1: { notes: 'saved note' } },
    equal,
  )
  if (clean.drafts.t1.notes !== 'saved note') fail('clean draft did not adopt refreshed notes')
  if (clean.saved.t1.notes !== 'saved note') fail('saved baseline did not adopt refreshed notes')

  const dirty = reconcileRefreshedDrafts(
    { t1: { notes: 'unsaved edit' } },
    { t1: { notes: '' } },
    { t1: { notes: 'saved note' } },
    equal,
  )
  if (dirty.drafts.t1.notes !== 'unsaved edit') fail('dirty draft was overwritten by refreshed notes')
}

// ---------------------------------------------------------------------------
// 18. Bare trade URLs in notes become short clickable links.
// ---------------------------------------------------------------------------
{
  const id = '944fd1bb-3b6a-4c78-bc1e-74844a3b6c0a'
  const html = linkifyBareUrlsInHtml(
    `<p>example https://trading-analyzer-web.vercel.app/trades/${id} and ` +
    `<a href="https://example.com/a-very-long-path">keep me</a></p>`,
  )
  if (!html.includes(`<a href="/trades/${id}" data-trade-link="${id}">Trade ↗</a>`)) {
    fail(`trade URL was not shortened/linkified: ${html}`)
  }
  if (!html.includes('>keep me</a>')) fail('existing anchor text was changed')

  const segments = splitTextByUrls(`see https://trading-analyzer-web.vercel.app/trades/${id}.`)
  if (segments[1]?.text !== 'Trade ↗' || segments[1]?.href !== `/trades/${id}`) {
    fail('pasted trade URL did not become a short link segment')
  }
  if (segments[2]?.text !== '.') fail('trailing punctuation was swallowed by pasted URL')
}

console.log('notes-preservation-regression: PASS')
