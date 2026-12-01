import { getMeta, setMeta } from '../review/cache'
import type { GameFacts } from './facts'

// Which of your opponents hold a title. A game's record doesn't say, but
// chess.com publishes the usernames holding each title: ten lists, kept in the
// review cache's meta store and read again after a week, since titles are still
// being earned. It is the title a player holds now, not when you played them.

/** Open titles by rank, then the women's titles. */
export const TITLES = ['GM', 'IM', 'FM', 'NM', 'CM', 'WGM', 'WIM', 'WFM', 'WNM', 'WCM'] as const
export type Title = (typeof TITLES)[number]

/** Lower-case username → title. */
export type Titles = Map<string, Title>

const CACHE = 'titledPlayers'
const WEEK = 7 * 24 * 3600 * 1000

type Stored = { at: number; players: Record<string, Title> }

/** One map from the lists, in the order of TITLES; a name on two lists keeps the first. */
export function mergeTitles(lists: { title: Title; players: string[] }[]): Titles {
  const out: Titles = new Map()
  for (const title of TITLES) {
    for (const list of lists) {
      if (list.title !== title) continue
      for (const p of list.players) {
        const name = p.toLowerCase()
        if (!out.has(name)) out.set(name, title)
      }
    }
  }
  return out
}

export function againstTitled(games: GameFacts[], titles: Titles): GameFacts[] {
  return games.filter((g) => titles.has(g.opponent.toLowerCase()))
}

/** Your games against each title, in the order of TITLES, leaving out titles you never met. */
export function byTitle(games: GameFacts[], titles: Titles): { title: Title; games: GameFacts[] }[] {
  const rows = new Map<Title, GameFacts[]>()
  for (const g of games) {
    const title = titles.get(g.opponent.toLowerCase())
    if (!title) continue
    const row = rows.get(title)
    if (row) row.push(g)
    else rows.set(title, [g])
  }
  return TITLES.flatMap((title) => (rows.has(title) ? [{ title, games: rows.get(title)! }] : []))
}

export async function cachedTitles(): Promise<{ titles: Titles; stale: boolean } | null> {
  try {
    const stored = await getMeta<Stored>(CACHE)
    if (!stored) return null
    return { titles: new Map(Object.entries(stored.players)), stale: Date.now() - stored.at > WEEK }
  } catch {
    return null
  }
}

/** Reads the ten lists, two at a time, and saves them. Null when any of them couldn't be read. */
export async function loadTitles(signal: AbortSignal): Promise<Titles | null> {
  const lists: { title: Title; players: string[] }[] = []
  let next = 0
  let failed = false
  const worker = async () => {
    while (next < TITLES.length && !failed && !signal.aborted) {
      const title = TITLES[next++]
      const players = await fetchTitle(title, signal)
      if (players) lists.push({ title, players })
      else failed = true
    }
  }
  await Promise.all([worker(), worker()])
  if (failed || signal.aborted) return null
  const titles = mergeTitles(lists)
  await setMeta(CACHE, { at: Date.now(), players: Object.fromEntries(titles) } satisfies Stored).catch(() => undefined)
  return titles
}

async function fetchTitle(title: Title, signal: AbortSignal): Promise<string[] | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(`https://api.chess.com/pub/titled/${title}`, { signal })
      if (res.ok) return ((await res.json()) as { players?: string[] }).players ?? []
    } catch {
      if (signal.aborted) return null
    }
    // Rate limited or a server hiccup: back off and try again.
    await new Promise((resolve) => setTimeout(resolve, attempt * 2000))
  }
  return null
}
