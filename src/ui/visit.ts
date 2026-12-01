// "Since your last visit" on Home: what the latest game and rating were when
// you were last here, so the page can say what has changed.

export type Seen = { latest: number; rating: number | null }

export type Visit = {
  /** When this visit began, in ms */
  started: number
  /** What had been seen before this visit began */
  base: Seen
  /** What this visit has seen so far */
  last: Seen
}

/** Opening the app again within this long is the same visit. */
const SAME_VISIT_MS = 6 * 3600 * 1000

/** The visit record after opening the page now: coming back after a gap starts a new visit, measured from what was last seen. */
export function visitNow(saved: Visit | null, current: Seen, now: number): Visit {
  if (!saved) return { started: now, base: current, last: current }
  if (now - saved.started > SAME_VISIT_MS) return { started: now, base: saved.last, last: current }
  return { ...saved, last: current }
}

export function loadVisit(): Visit | null {
  try {
    return JSON.parse(localStorage.getItem('homeVisit') ?? 'null') as Visit | null
  } catch {
    return null
  }
}

export function saveVisit(visit: Visit) {
  try {
    localStorage.setItem('homeVisit', JSON.stringify(visit))
  } catch {
    // ignore
  }
}
