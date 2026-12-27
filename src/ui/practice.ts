import type { Side } from '../insights/facts'
import { colorAt, labelAt, moveNumberAt, type GameSummary } from '../review/summary'
import type { Label } from '../review/types'

// Practice positions: every move in a reviewed game where you made a mistake,
// blunder or miss. The summary says where they are; the full review (loaded
// one at a time) holds the position and the engine's move.

export type Puzzle = {
  /** `${gameId}:${index}` */
  id: string
  gameId: string
  /** Index into the review's moves, and into the summary's per-ply arrays */
  index: number
  depth: number
  /** Where to open the review: just after the move */
  ply: number
  label: Label
  moveNumber: number
  side: Side
  endTime: number
}

export const PRACTICE_LABELS: Label[] = ['mistake', 'blunder', 'miss']

// Kept per summary: a refresh that changes one game's review rebuilds only that game's positions.
const puzzlesOf = new WeakMap<GameSummary, { side: Side; endTime: number; puzzles: Puzzle[] }>()

function gamePuzzles(s: GameSummary, side: Side, endTime: number): Puzzle[] {
  const known = puzzlesOf.get(s)
  if (known && known.side === side && known.endTime === endTime) return known.puzzles
  const mine = side === 'white' ? 'w' : 'b'
  const puzzles: Puzzle[] = []
  for (let i = 0; i < s.labels.length; i++) {
    if (colorAt(s, i) !== mine) continue
    const label = labelAt(s, i)
    if (!PRACTICE_LABELS.includes(label)) continue
    puzzles.push({ id: `${s.gameId}:${i}`, gameId: s.gameId, index: i, depth: s.depth, ply: s.firstPly + i, label, moveNumber: moveNumberAt(s, i), side, endTime })
  }
  puzzlesOf.set(s, { side, endTime, puzzles })
  return puzzles
}

/**
 * Newest games first, in move order within a game. `game` says which colour
 * you played in a game, or null for a game that isn't in your history.
 */
export function practicePool(
  summaries: GameSummary[],
  game: (gameId: string) => { side: Side; endTime: number } | null,
  only?: Set<string>,
): Puzzle[] {
  const out: Puzzle[] = []
  for (const s of summaries) {
    if (only && !only.has(s.gameId)) continue
    const g = game(s.gameId)
    if (g) for (const p of gamePuzzles(s, g.side, g.endTime)) out.push(p)
  }
  return out.sort((a, b) => b.endTime - a.endTime || a.index - b.index)
}

/** Puzzles solved before, kept so practice starts with ones you haven't done. */
const SOLVED_KEY = 'practiceSolved'
const SOLVED_MAX = 5000

export function loadSolved(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SOLVED_KEY) ?? '[]') as string[])
  } catch {
    return new Set()
  }
}

export function saveSolved(solved: Set<string>) {
  try {
    localStorage.setItem(SOLVED_KEY, JSON.stringify([...solved].slice(-SOLVED_MAX)))
  } catch {
    // ignore
  }
}

/**
 * Where practice stands between visits: the positions missed and waiting to
 * come round again (oldest first), the next new position, and the run of
 * results.
 */
export type Progress = {
  again: string[]
  /** Id of the next position in the main order, or null to start from the top */
  next: string | null
  /** The latest results, oldest first: true for solved first try without help */
  form: boolean[]
  /** Positions answered in all */
  played: number
  streak: number
  best: number
}

const PROGRESS_KEY = 'practiceProgress'
const FORM_MAX = 16
/** A missed position comes back after this many others. */
export const REPEAT_AFTER = 4

export function loadProgress(): Progress {
  const fresh: Progress = { again: [], next: null, form: [], played: 0, streak: 0, best: 0 }
  try {
    return { ...fresh, ...(JSON.parse(localStorage.getItem(PROGRESS_KEY) ?? '{}') as Partial<Progress>) }
  } catch {
    return fresh
  }
}

export function saveProgress(progress: Progress) {
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress))
  } catch {
    // ignore
  }
}

/** The progress after a position was answered: a miss queues it to come back, a first-try solve clears it. */
export function withResult(progress: Progress, id: string, firstTry: boolean): Progress {
  const waiting = progress.again.filter((x) => x !== id)
  const streak = firstTry ? progress.streak + 1 : 0
  return {
    ...progress,
    again: firstTry ? waiting : [...waiting, id],
    form: [...progress.form, firstTry].slice(-FORM_MAX),
    played: progress.played + 1,
    streak,
    best: Math.max(progress.best, streak),
  }
}

/** Unsolved first, keeping the pool's order within each group. */
export function practiceOrder(pool: Puzzle[], solved: Set<string>): Puzzle[] {
  return [...pool.filter((p) => !solved.has(p.id)), ...pool.filter((p) => solved.has(p.id))]
}
