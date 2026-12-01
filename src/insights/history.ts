import { fetchArchives, fetchMonth, type ChessComGame } from '../chesscom/api'
import type { GameFacts } from './facts'

// A player's whole chess.com history, one IndexedDB record per month. A month
// that has closed never changes, so only the open ones are refetched.

const DB = 'chess-app-history'
const STORE = 'months'
/** Each player's archive list from the last load, so a reload can draw from the cache before chess.com answers. */
const ARCHIVES = 'archives'
/** Game facts by player and month; see readFacts. */
const FACTS = 'facts'

type MonthRecord = { url: string; games: ChessComGame[]; fetchedAt: number }
type FactsRecord = { build: string; facts: GameFacts[] }

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2)
    req.onupgradeneeded = () => {
      for (const name of [STORE, ARCHIVES, FACTS]) if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function get<T>(db: IDBDatabase | null, store: string, key: string): Promise<T | null> {
  if (!db) return Promise.resolve(null)
  return new Promise((resolve) => {
    const req = db.transaction(store).objectStore(store).get(key)
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null)
    req.onerror = () => resolve(null)
  })
}

async function put(db: IDBDatabase | null, store: string, entries: [key: string, value: unknown][]): Promise<void> {
  if (!db || entries.length === 0) return
  await new Promise<void>((resolve) => {
    const tx = db.transaction(store, 'readwrite')
    for (const [key, value] of entries) tx.objectStore(store).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => resolve()
  })
}

/**
 * True when a copy of this month fetched at `fetchedAt` (ms) has every game the
 * month will ever have. chess.com files a game under its month on the Pacific
 * coast, so a month takes games until eight hours after it ends in UTC; twelve
 * leaves room. Going by the date here instead froze the month ten hours early
 * in Israel, and every game of that stretch was never fetched.
 */
export function isClosed(archiveUrl: string, fetchedAt: number): boolean {
  const [year, month] = archiveUrl.split('/').slice(-2).map(Number)
  // `month` counts from 1, so as a Date month it is already the one after.
  return fetchedAt >= Date.UTC(year, month, 1, 12)
}

const sortNewestFirst = (games: ChessComGame[]) => games.sort((a, b) => b.endTime - a.endTime)

/** Every standard game the player has, newest first. */
export async function loadHistory(
  username: string,
  onProgress: (monthsDone: number, months: number) => void,
  signal?: AbortSignal,
): Promise<ChessComGame[]> {
  const db = await open().catch(() => null)
  const archives = await fetchArchives(username)
  const all: ChessComGame[] = []
  let done = 0
  for (const url of archives) {
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError')
    let rec = await get<MonthRecord>(db, STORE, url)
    if (!rec || !isClosed(url, rec.fetchedAt)) {
      rec = { url, games: await fetchMonth(url), fetchedAt: Date.now() }
      await put(db, STORE, [[url, rec]])
    }
    all.push(...rec.games)
    onProgress(++done, archives.length)
  }
  await put(db, ARCHIVES, [[username.toLowerCase(), archives]])
  return sortNewestFirst(all)
}

/**
 * The history as the last load left it, without asking chess.com: null when
 * there's no complete copy. The current month may be behind; loadHistory
 * brings it up to date.
 */
export async function loadCachedHistory(username: string): Promise<ChessComGame[] | null> {
  const db = await open().catch(() => null)
  const archives = await get<string[]>(db, ARCHIVES, username.toLowerCase())
  if (!archives) return null
  const months = await Promise.all(archives.map((url) => get<MonthRecord>(db, STORE, url)))
  if (months.some((m) => m === null)) return null
  return sortNewestFirst(months.flatMap((m) => m!.games))
}

const factsKey = (username: string, month: string) => `${username.toLowerCase()}|${month}`

/**
 * Facts saved by `build`, by game id. Working them out reads every PGN, about
 * a second for ten thousand games, and a game's facts never change, so they
 * are kept between visits. Facts saved by another build are left out, since
 * the code that made them may have changed.
 */
export async function readFacts(username: string, build: string): Promise<Map<string, GameFacts>> {
  const out = new Map<string, GameFacts>()
  const db = await open().catch(() => null)
  if (!db) return out
  const records = await new Promise<FactsRecord[]>((resolve) => {
    const req = db.transaction(FACTS).objectStore(FACTS).getAll(IDBKeyRange.bound(factsKey(username, ''), factsKey(username, '￿')))
    req.onsuccess = () => resolve(req.result as FactsRecord[])
    req.onerror = () => resolve([])
  })
  for (const r of records) if (r.build === build) for (const f of r.facts) out.set(f.id, f)
  return out
}

/** Saves the facts of every month that has a game in `changed`, so a new game rewrites only its own month. */
export async function saveFacts(username: string, build: string, all: GameFacts[], changed: GameFacts[]): Promise<void> {
  const monthOf = (f: GameFacts) => new Date(f.endTime * 1000).toISOString().slice(0, 7)
  const months = new Set(changed.map(monthOf))
  const byMonth = new Map<string, GameFacts[]>()
  for (const f of all) {
    const m = monthOf(f)
    if (!months.has(m)) continue
    const list = byMonth.get(m)
    if (list) list.push(f)
    else byMonth.set(m, [f])
  }
  const db = await open().catch(() => null)
  await put(
    db,
    FACTS,
    [...byMonth].map(([m, facts]) => [factsKey(username, m), { build, facts } satisfies FactsRecord]),
  )
}
