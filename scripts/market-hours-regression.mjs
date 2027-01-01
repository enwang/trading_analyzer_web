import { isUsRegularMarketHours } from '../lib/market-hours.ts'

function assertHours(iso, expected, label) {
  const actual = isUsRegularMarketHours(new Date(iso))
  if (actual !== expected) {
    console.error(
      `market-hours-regression: FAIL - ${label} (${iso}): expected ${expected}, got ${actual}`
    )
    process.exit(1)
  }
}

// Regular session: Mon 2027-01-04 10:00 ET.
assertHours('2027-01-04T15:00:00Z', true, 'regular Monday morning ET')
// Before open / after close / weekend.
assertHours('2027-01-04T14:00:00Z', false, 'premarket 09:00 ET')
assertHours('2027-01-04T21:00:00Z', false, 'after close 16:00 ET')
assertHours('2027-01-02T15:00:00Z', false, 'Saturday')
// New Year's Day 2027 is a Friday holiday — the bug Wilson hit: opening the
// app mid-day on a non-trading day must land on Overview, not Themes.
assertHours('2027-01-01T18:52:00Z', false, "New Year's Day 13:52 ET")
// Other 2027 NYSE holidays, all mid-session ET.
assertHours('2027-01-18T15:00:00Z', false, 'MLK Day')
assertHours('2027-02-15T15:00:00Z', false, 'Presidents Day')
assertHours('2027-03-26T14:00:00Z', false, 'Good Friday 2027')
assertHours('2027-05-31T14:00:00Z', false, 'Memorial Day')
assertHours('2027-06-18T14:00:00Z', false, 'Juneteenth observed (Jun 19 = Sat)')
assertHours('2027-07-05T14:00:00Z', false, 'July 4 observed (Jul 4 = Sun)')
assertHours('2027-09-06T14:00:00Z', false, 'Labor Day')
assertHours('2027-11-25T15:00:00Z', false, 'Thanksgiving')
assertHours('2027-12-24T15:00:00Z', false, 'Christmas observed (Dec 25 = Sat)')
assertHours('2027-12-31T15:00:00Z', false, "New Year's 2028 observed (Jan 1 = Sat)")
// Early closes: open in the morning, closed after 13:00 ET.
assertHours('2027-11-26T15:00:00Z', true, 'day after Thanksgiving 10:00 ET')
assertHours('2027-11-26T18:30:00Z', false, 'day after Thanksgiving 13:30 ET')
assertHours('2026-12-24T15:00:00Z', true, 'Christmas Eve 2026 10:00 ET')
assertHours('2026-12-24T18:30:00Z', false, 'Christmas Eve 2026 13:30 ET')

console.log('market-hours-regression: PASS')
