import { Chess, type Move } from 'chess.js'
import type { ChessComGame } from '../../chesscom/api'
import { getBook } from '../../openings'
import { winPercent, winPercentFor } from '../../review/accuracy'
import { MAX_MS_PER_POSITION, MIN_REVIEW_DEPTH } from '../../review/analyseGame'
import { buildReview, judgeMove, terminalScore } from '../../review/buildReview'
import { saveReview } from '../../review/cache'
import { clockInput } from '../../review/reviewGame'
import { uciToSan } from '../../review/format'
import type { PositionAnalysis, Review, ReviewedMove, Score } from '../../review/types'
import { Engine, type WorkerLike } from '../../stockfish/engine'
import { PRACTICE_LABELS } from '../../ui/practice'

// The engine work behind the page, arranged so the reader never waits for it.
//
// Two kinds of engine. The app's Stockfish carries a 94 MB network and takes
// about ten seconds to start; it is kept for full reviews, which are saved and
// must match the reviews made everywhere else. The same Stockfish with a small
// network starts in a second or two and searches as fast: it finds the first
// question in a game and judges the answers, neither of which is saved.
//
// A game nobody has reviewed gets its first question from the game's own moves
// (where material was dropped, no engine) and a search of that one move. A
// shallow pass over every position then draws the game. Both are done ahead of
// time for the latest games and kept, so a game opens on its question. The full
// review runs behind on several engines at once, each search kept as it lands,
// so a reload picks it up where it stopped.
//
// While a question is on the board every legal answer is searched at once, so
// an answer is judged by looking it up.

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'
/** The first pass: enough to see a dropped piece or a missed mate, at a few hundredths of a second a position. */
const QUICK_DEPTH = 7
const QUICK_MS = 200
/** The first look at a move before it is asked for: well under a tenth of a second on each of the two positions either side of it. */
const GLANCE_DEPTH = 10
const GLANCE_MS = 250
/** A drop this large at a glance, in win percent, is asked for at once; a smaller one is looked at again first. */
const PLAIN_DROP = 20
/** The second look, close to a review's depth. */
const CHECK_DEPTH = 14
const CHECK_MS = 700
const CHECK_FLOOR = 12
/** A review search that has not come back after this long has hung; a search is capped at about half of it. */
const HUNG_MS = 60000
/** Every legal answer to a question is searched to here, or for this long. */
const WEIGH_DEPTH = 16
const WEIGH_MS = 12000
/** An answer given before that search is deep enough is searched by itself: a quarter of a second or less. */
const ONE_DEPTH = 12
const ONE_MS = 400
const ONE_FLOOR = 10

export const positions = (moves: Move[]) => [moves[0]?.before ?? START, ...moves.map((m) => m.after)]

const cancelled = () => new DOMException('Cancelled', 'AbortError')

// ---------- which moves are asked

/**
 * True when a move is worth asking for again: it cost real winning chances, the
 * game was not as good as lost before it, and it was not still clearly won after it.
 * Inside a won position nearly any move "holds", so a question there teaches nothing.
 * Both arguments are White's win percent.
 */
export function decisive(before: number, after: number, mover: 'w' | 'b', index: number): boolean {
  const was = mover === 'w' ? before : 100 - before
  const is = mover === 'w' ? after : 100 - after
  // In the first five moves only a real drop counts: a shade lost in the opening is a matter of taste.
  const least = index < 10 ? 30 : 10
  return was - is >= least && was >= 30 && is < 75
}

/** One of your moves that the page asks for: a mistake the engine has an answer to, where the answer mattered. */
export function worthAsking(r: Review, i: number, mine: 'w' | 'b'): boolean {
  const m = r.moves[i]
  if (!m || m.color !== mine || !PRACTICE_LABELS.includes(m.label) || !m.bestUci || !m.scoreBest) return false
  return decisive(i === 0 ? r.initialWinPercent : r.moves[i - 1].winPercentAfter, m.winPercentAfter, mine, i)
}

/** A question as it is put: the move with the engine's figures of the moment, the reply the move let in, and how that reply goes on (UCI). */
export type Ask = { move: ReviewedMove; letIn: string | null; afterLine: string[] }

const PIECE_VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 }

/** White's win percent at each position, for drawing a game from its analyses alone. */
export const winsOf = (analyses: PositionAnalysis[]): number[] => analyses.map((a) => winPercent(a.lines[0]?.score ?? { kind: 'cp', cp: 0 }))

/** What your move at `i` gave away, in your win percent, going by the two positions either side of it. */
function dropAt(analyses: PositionAnalysis[], i: number, mine: 'w' | 'b'): number {
  const best = analyses[i].lines[0]
  const after = analyses[i + 1].lines[0]
  if (!best || !after) return 0
  return winPercentFor(best.score, mine) - winPercentFor(after.score, mine)
}

/**
 * The question your move at `i` makes, or null when it is not one to ask. It
 * is judged as a review judges it, from the two positions either side of it,
 * without building the review: that takes a third of a second a game.
 */
function questionAt(moves: Move[], analyses: PositionAnalysis[], i: number, mine: 'w' | 'b'): Ask | null {
  const m = moves[i]
  const before = analyses[i]
  const after = analyses[i + 1]
  const bestUci = before.lines[0]?.pv[0]
  if (m.color !== mine || !bestUci || !after.lines[0]) return null
  if (!decisive(winPercent(before.lines[0].score), winPercent(after.lines[0].score), mine, i)) return null
  const prev = moves[i - 1]
  const j = judgeMove(
    { color: mine, uci: m.lan, fenBefore: m.before, fenAfter: m.after, capturedValue: m.captured ? PIECE_VALUE[m.captured] : 0, isRecapture: !!(prev?.captured && m.captured && prev.to === m.to), inBook: false, opponentLoss: null },
    before,
    after,
  )
  if (!PRACTICE_LABELS.includes(j.label) || !j.scoreBest) return null
  const reply = after.lines[0].pv[0]
  return {
    move: {
      ply: i + 1,
      color: mine,
      san: m.san,
      uci: m.lan,
      fenBefore: m.before,
      fenAfter: m.after,
      label: j.label,
      loss: j.loss,
      accuracy: j.accuracy,
      winPercentAfter: winPercent(j.scoreAfter),
      scoreAfter: j.scoreAfter,
      bestUci,
      bestSan: uciToSan(m.before, bestUci),
      bestLine: before.lines[0].pv.slice(0, 8),
      scoreBest: j.scoreBest,
      note: null,
      opening: null,
    },
    letIn: reply ? uciToSan(m.after, reply) : null,
    afterLine: after.lines[0].pv.slice(0, 8),
  }
}

// ---------- the engines

type Search = (fen: string, depth: number, maxMs: number, floor: number) => Promise<PositionAnalysis>
type Slot = { engine: Engine; yielding: AbortController | null }

const LITE_WORKER = '/stockfish/stockfish-19-lite.js'
/** Small-network engines, for everything the reader waits on. The first also searches the answers to the question on the board. */
const quick: Slot[] = []
const QUICK_ENGINES = 3
/**
 * Full engines beside the app's own, for reviews. Two: measured on an i5-1235U, two reviewed a game in about 0.6
 * of the time one took, and four were no faster than two. Each takes about six seconds to load its network.
 */
const pool: Engine[] = []
/** Foreground searches waiting or running; searches made ahead of time stop for them. */
let urgent = 0
const waiting: (() => void)[] = []

function quickSlots(): Slot[] {
  for (let i = quick.length - 1; i >= 0; i--) if (!quick[i].engine.alive) quick.splice(i, 1)
  // One line a search: the first question needs the best move and its score, not the runner-up.
  while (quick.length < QUICK_ENGINES) quick.push({ engine: new Engine({ hashMb: 16, multiPv: 1, worker: new Worker(LITE_WORKER) as unknown as WorkerLike }), yielding: null })
  return quick
}

function reviewers(): Engine[] {
  const want = (navigator.hardwareConcurrency || 4) >= 8 ? 2 : 1
  for (let i = pool.length - 1; i >= 0; i--) if (!pool[i].alive) pool.splice(i, 1)
  while (pool.length < want) pool.push(new Engine({ hashMb: 32 }))
  return pool
}

/** Starts the small engines, which the first answer needs. */
export function wakeQuick(): void {
  quickSlots()
}

/** Starts the review engines loading, so they are ready by the time there is a game for them. */
export function wake(): void {
  reviewers()
}

/** Shuts the review engines down, which hold most of the memory; they are started again when there is work. */
export function rest(): void {
  for (const engine of pool.splice(0)) engine.terminate()
}

if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => {
    rest()
    for (const slot of quick.splice(0)) slot.engine.terminate()
  })

/** Work the reader is waiting for: searches made ahead of time stop until it is done, and are made again afterwards. */
async function first<T>(run: () => Promise<T>): Promise<T> {
  urgent++
  for (const slot of quick) slot.yielding?.abort()
  try {
    return await run()
  } finally {
    if (--urgent === 0) for (const go of waiting.splice(0)) go()
  }
}

/** A search made ahead of time: it gives way to foreground work and is made again once that is done. */
function patient(slot: Slot, signal: AbortSignal): Search {
  return async (fen, depth, maxMs, floor) => {
    for (;;) {
      while (urgent > 0) await new Promise<void>((go) => waiting.push(go))
      if (signal.aborted) throw cancelled()
      const mine = new AbortController()
      const stop = () => mine.abort()
      signal.addEventListener('abort', stop, { once: true })
      slot.yielding = mine
      try {
        return await slot.engine.analyse(fen, depth, maxMs, floor, mine.signal)
      } catch (err) {
        if (signal.aborted || !mine.signal.aborted) throw err
      } finally {
        signal.removeEventListener('abort', stop)
        slot.yielding = null
      }
    }
  }
}

/** The small engines for a game not on the table. The first is left to the answers of the question on the board. */
const ahead = (signal: AbortSignal): Search[] =>
  quickSlots()
    .slice(1)
    .map((slot) => patient(slot, signal))

/** Every small engine, for the game on the table. */
const front = (signal: AbortSignal): Search[] => quickSlots().map((slot) => (fen, depth, maxMs, floor) => slot.engine.analyse(fen, depth, maxMs, floor, signal))

/** Shares `items` out between the engines, each taking the next one as it comes free. */
async function spread<T>(searches: Search[], items: T[], run: (search: Search, item: T) => Promise<void>): Promise<void> {
  const todo = [...items]
  await Promise.all(
    searches.map(async (search) => {
      for (let item = todo.shift(); item !== undefined; item = todo.shift()) await run(search, item)
    }),
  )
}

// ---------- what is kept between visits

const DB = 'chess-app-desk'
const DEEP = 'deep'
const STARTS = 'starts'
/** First questions are kept for this many games; a game's goes once its review is saved. */
const STARTS_MAX = 60

let connection: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(DEEP)
      req.result.createObjectStore(STARTS)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).catch((err) => {
    connection = null
    throw err
  })
  return connection
}

const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })

/** Storage that fails is storage that isn't there: the page works without it, only slower. */
async function stored<T>(mode: IDBTransactionMode, store: string, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    return await request(run((await open()).transaction(store, mode).objectStore(store)))
  } catch {
    return undefined
  }
}

const gameRange = (gameId: string) => IDBKeyRange.bound(`${gameId}|`, `${gameId}|￿`)

/**
 * Full-depth searches by position, kept while the page is open and on disk
 * until the game's review is saved: a review that was interrupted, by another
 * game going on the table or by the page being closed, picks up where it stopped.
 */
const deep = new Map<string, PositionAnalysis>()

/** What the page knows of a game nobody has reviewed: every position at a glance, and the move to ask for with its question. */
export type Start = {
  gameId: string
  analyses: PositionAnalysis[]
  target: number | null
  ask: Ask | null
}

const starts = new Map<string, Start>()
let startsRead: Promise<void> | null = null

/** Reads the first questions kept from earlier visits. */
export function readStarts(): Promise<void> {
  startsRead ??= stored<Start[]>('readonly', STARTS, (s) => s.getAll()).then((all) => {
    // A first question kept in an older shape is found again.
    for (const start of all ?? []) if ('ask' in start && (!start.ask || 'afterLine' in start.ask) && !starts.has(start.gameId)) starts.set(start.gameId, start)
  })
  return startsRead
}

export const startOf = (gameId: string): Start | null => starts.get(gameId) ?? null

function keepStart(start: Start): void {
  starts.delete(start.gameId)
  starts.set(start.gameId, start)
  void stored('readwrite', STARTS, (s) => s.put(start, start.gameId))
  for (const old of [...starts.keys()].slice(0, Math.max(0, starts.size - STARTS_MAX))) {
    starts.delete(old)
    void stored('readwrite', STARTS, (s) => s.delete(old))
  }
}

// ---------- a game nobody has reviewed

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 }

/** Material on the board from `mine`'s side, in pawns. */
function balance(fen: string, mine: 'w' | 'b'): number {
  let total = 0
  for (const c of fen.split(' ')[0]) {
    const value = VALUE[c.toLowerCase()]
    if (value) total += (c === c.toLowerCase()) === (mine === 'b') ? value : -value
  }
  return total
}

/**
 * Your moves after which you were material down once the exchanges had played
 * out (your next move made), while the material had been about level before:
 * the first time a piece went comes first, then smaller losses. It reads only
 * the game score, so it is instant; what it finds is a hunch for the engine to
 * confirm. Losses in a game already a piece down are left to the engine.
 */
export function droppedMaterial(moves: Move[], mine: 'w' | 'b'): { index: number; lost: number }[] {
  const fens = positions(moves)
  const out: { index: number; lost: number }[] = []
  for (let i = 0; i < moves.length; i++) {
    if (moves[i].color !== mine) continue
    const before = balance(fens[i], mine)
    const settled = fens[Math.min(fens.length - 1, i + 3)]
    const lost = before - balance(settled, mine)
    // A pawn can be a gambit; from a minor piece for a pawn up it is worth a look.
    if (lost >= 2 && before >= -1) out.push({ index: i, lost })
  }
  return out.sort((a, b) => Number(b.lost >= 3) - Number(a.lost >= 3) || a.index - b.index)
}

/** Analyses that say nothing, to stand in for positions the engine hasn't reached. */
function unread(moves: Move[]): PositionAnalysis[] {
  return positions(moves).map((fen) => ({ fen, depth: 0, requestedDepth: 0, lines: [{ score: terminalScore(fen) ?? { kind: 'cp' as const, cp: 0 }, pv: [] }] }))
}

type Reading = {
  /** A move to ask for was found before the rest of the game was looked at */
  asked?: (start: Start) => void
  /** The whole game has been searched at a glance and can be drawn */
  drawn?: (start: Start) => void
}

/**
 * Finds the first move to ask for in a game nobody has reviewed. The move is
 * asked on a glance when what it gave away is plain, and looked at harder first
 * when it isn't; either way it is settled before it is returned, so a question
 * once shown is never withdrawn.
 */
async function findStart(game: ChessComGame, moves: Move[], mine: 'w' | 'b', skip: (index: number) => boolean, searches: Search[], on: Reading = {}): Promise<Start> {
  const fens = positions(moves)
  let analyses = unread(moves)
  const looked = new Set<number>()
  /** Searches the two positions either side of a move and gives its question, if it is one to ask. */
  const settle = async (i: number): Promise<Ask | null> => {
    const pair = [i, i + 1].filter((k) => !terminalScore(fens[k]))
    const look = async (depth: number, maxMs: number, floor: number) => {
      const next = [...analyses]
      await spread(searches, pair, async (search, k) => {
        next[k] = deep.get(fens[k]) ?? (await search(fens[k], depth, maxMs, floor))
      })
      analyses = next
      return questionAt(moves, analyses, i, mine)
    }
    looked.add(i)
    const ask = await look(GLANCE_DEPTH, GLANCE_MS, 0)
    return ask && dropAt(analyses, i, mine) < PLAIN_DROP ? look(CHECK_DEPTH, CHECK_MS, CHECK_FLOOR) : ask
  }

  let target: number | null = null
  let ask: Ask | null = null
  const dropped = droppedMaterial(moves, mine).find((d) => !skip(d.index))
  if (dropped && (ask = await settle(dropped.index))) {
    target = dropped.index
    on.asked?.({ gameId: game.uuid, analyses, target, ask })
  }

  // Every position at a glance, shared out between the engines. Positions searched harder keep that search.
  const quick = [...analyses]
  const shallow = fens.map((_, k) => k).filter((k) => analyses[k].depth === 0 && !terminalScore(fens[k]))
  await spread(searches, shallow, async (search, k) => {
    quick[k] = deep.get(fens[k]) ?? (await search(fens[k], QUICK_DEPTH, QUICK_MS, 0))
  })
  analyses = quick
  on.drawn?.({ gameId: game.uuid, analyses, target, ask })

  // With nothing dropped, the glance over the game says where the most went: those moves are looked at in turn.
  for (let tries = 0; tries < 4 && target === null; tries++) {
    const candidate = moves
      .map((_, i) => i)
      .filter((i) => moves[i].color === mine && !looked.has(i) && !skip(i) && questionAt(moves, analyses, i, mine))
      .sort((x, y) => dropAt(analyses, y, mine) - dropAt(analyses, x, mine))[0]
    if (candidate === undefined) break
    if ((ask = await settle(candidate))) target = candidate
  }
  const start = { gameId: game.uuid, analyses, target, ask }
  keepStart(start)
  return start
}

/** The first question of the game on the table: every small engine takes part, and games being read ahead wait. */
export function startNow(game: ChessComGame, moves: Move[], mine: 'w' | 'b', skip: (index: number) => boolean, signal: AbortSignal, on?: Reading): Promise<Start> {
  return first(() => findStart(game, moves, mine, skip, front(signal), on))
}

/** The first question of a game not on the table, found ahead of time. */
export function startAhead(game: ChessComGame, moves: Move[], mine: 'w' | 'b', skip: (index: number) => boolean, signal: AbortSignal): Promise<Start> {
  return findStart(game, moves, mine, skip, ahead(signal))
}

/**
 * The whole game at full depth, saved as its review. The review engines share
 * the positions out; each search is kept as it lands, in memory and on disk,
 * so an interrupted review loses at most the positions it was on.
 */
export async function fullReview(
  game: ChessComGame,
  moves: Move[],
  depth: number,
  onProgress: (done: number, total: number) => void,
  signal: AbortSignal,
  /** A position's full-depth search has landed; `analyses` has every position searched that deep so far */
  onPosition?: (index: number, analyses: (PositionAnalysis | undefined)[]) => void,
): Promise<Review> {
  const fens = positions(moves)
  const kept = await stored<PositionAnalysis[]>('readonly', DEEP, (s) => s.getAll(gameRange(game.uuid)))
  for (const a of kept ?? []) if (a.requestedDepth === depth && !deep.has(a.fen)) deep.set(a.fen, a)
  if (signal.aborted) throw cancelled()

  const out: (PositionAnalysis | undefined)[] = fens.map((fen) => {
    const over = terminalScore(fen)
    return over ? { fen, depth, requestedDepth: depth, lines: [{ score: over, pv: [] }] } : deep.get(fen)
  })
  const todo = fens.map((_, i) => i).filter((i) => !out[i])
  let done = fens.length - todo.length
  onProgress(done, fens.length)
  // Each engine starts the game with a clean hash, so one game's search can't leak into the next, and starts as
  // soon as it has loaded, without waiting for the others. A search that hangs takes its engine down with it:
  // the review fails, and what it had found is on disk for the next attempt.
  const searches = (todo.length ? reviewers() : []).map((engine): Search => {
    let fresh: Promise<void> | null = null
    return async (fen, depth, maxMs, floor) => {
      await (fresh ??= engine.newGame())
      const hung = setTimeout(() => engine.terminate(), HUNG_MS)
      try {
        return await engine.analyse(fen, depth, maxMs, floor, signal)
      } finally {
        clearTimeout(hung)
      }
    }
  })
  await spread(searches, todo, async (search, i) => {
    const found = deep.get(fens[i]) ?? (await search(fens[i], depth, MAX_MS_PER_POSITION, MIN_REVIEW_DEPTH))
    deep.set(fens[i], found)
    out[i] = found
    void stored('readwrite', DEEP, (s) => s.put(found, `${game.uuid}|${i}`))
    onProgress(++done, fens.length)
    onPosition?.(i, out)
  })
  if (signal.aborted) throw cancelled()
  const review = buildReview(game.uuid, moves, out as PositionAnalysis[], getBook(), clockInput(game))
  await saveReview(review)
  for (const fen of fens) deep.delete(fen)
  starts.delete(game.uuid)
  void stored('readwrite', STARTS, (s) => s.delete(game.uuid))
  void stored('readwrite', DEEP, (s) => s.delete(gameRange(game.uuid)))
  return review
}

// ---------- every answer to a question, searched ahead of the answer

export type Weighed = {
  depth: number
  /** The best move's win percent for the side to move */
  best: number
  /** By move in UCI: what it leads to, its win percent for the mover, and the line that answers it (UCI, the reply first) */
  moves: Map<string, { score: Score; win: number; line: string[] }>
}

/**
 * Searches every legal move of a position at once, deeper and deeper, handing
 * over the table each time a depth is complete. It runs until it is as deep as
 * it goes or `signal` is aborted.
 */
export async function weigh(fen: string, signal: AbortSignal, onUpdate: (w: Weighed) => void): Promise<void> {
  const mover = fen.split(' ')[1] === 'w' ? 'w' : 'b'
  let legal = 0
  try {
    legal = new Chess(fen).moves().length
  } catch {
    return
  }
  if (legal === 0) return
  try {
    await quickSlots()[0].engine.analyseLive(fen, {
      multiPv: legal,
      maxDepth: WEIGH_DEPTH,
      maxMs: WEIGH_MS,
      signal,
      onUpdate: ({ depth, lines }) => {
        if (lines.length < legal) return
        const moves: Weighed['moves'] = new Map()
        for (const line of lines) if (line.pv[0]) moves.set(line.pv[0], { score: line.score, win: winPercentFor(line.score, mover), line: line.pv.slice(1, 7) })
        onUpdate({ depth, best: winPercentFor(lines[0].score, mover), moves })
      },
    })
  } catch {
    // Aborted, or the engine went: the table already handed over stands.
  }
}

/**
 * One answer searched by itself, for a try made before the search of every
 * answer is deep enough to look it up in: the position after the move, on an
 * engine the other search isn't using. Null when the engine could not be asked.
 */
export async function weighOne(fenAfter: string): Promise<{ score: Score; line: string[] } | null> {
  try {
    const line = (await first(() => quickSlots()[1].engine.analyse(fenAfter, ONE_DEPTH, ONE_MS, ONE_FLOOR))).lines[0]
    return line ? { score: line.score, line: line.pv.slice(0, 6) } : null
  } catch {
    return null
  }
}
