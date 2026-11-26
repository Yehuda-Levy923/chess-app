import { colorAt, labelAt, type GameSummary } from '../review/summary'
import type { ReviewedGame } from './engineStats'
import type { GameFacts, Outcome } from './facts'

// Figures chess.com's public Stats pages show for a player (highlights,
// endgame results by position, opening figures), worked out from our own
// games and reviews. Opponent ratings are the ones going into each game, not
// chess.com's after-game numbers (see withPreGameRatings).

export type Highlights = {
  highest: { rating: number; time: number } | null
  bestWin: { opponent: string; rating: number; id: string } | null
  /** Longest run of consecutive wins */
  bestStreak: number
  /** Average opponent rating overall and by result; null when there were no such games */
  opponents: Record<'all' | Outcome, number | null>
}

export function highlights(games: GameFacts[]): Highlights {
  const rated = games.filter((g) => g.rated)
  let highest: Highlights['highest'] = null
  let bestWin: Highlights['bestWin'] = null
  for (const g of rated) {
    if (!highest || g.myRating > highest.rating) highest = { rating: g.myRating, time: g.endTime }
    if (g.outcome === 'won' && (!bestWin || g.oppRatingBefore > bestWin.rating)) bestWin = { opponent: g.opponent, rating: g.oppRatingBefore, id: g.id }
  }

  let bestStreak = 0
  let run = 0
  for (const g of [...games].sort((a, b) => a.endTime - b.endTime)) {
    run = g.outcome === 'won' ? run + 1 : 0
    bestStreak = Math.max(bestStreak, run)
  }

  const mean = (list: GameFacts[]) => (list.length ? Math.round(list.reduce((s, g) => s + g.oppRatingBefore, 0) / list.length) : null)
  const opponents = {
    all: mean(rated),
    won: mean(rated.filter((g) => g.outcome === 'won')),
    drawn: mean(rated.filter((g) => g.outcome === 'drawn')),
    lost: mean(rated.filter((g) => g.outcome === 'lost')),
  }
  return { highest, bestWin, bestStreak, opponents }
}

export type Standing = 'better' | 'equal' | 'worse'

export type EndgameRow = { games: GameFacts[]; won: number; drawn: number; lost: number }

/**
 * Results of games that reached an endgame, grouped by where you stood when it
 * began: your winning chances at the first endgame position, at or above
 * `better` percent counting as better and at or below `worse` as worse. These
 * cut-offs are ours; chess.com doesn't publish its own.
 */
export function endgameResults(games: ReviewedGame[], { better = 60, worse = 40 } = {}): Record<Standing, EndgameRow> {
  const rows: Record<Standing, EndgameRow> = {
    better: { games: [], won: 0, drawn: 0, lost: 0 },
    equal: { games: [], won: 0, drawn: 0, lost: 0 },
    worse: { games: [], won: 0, drawn: 0, lost: 0 },
  }
  for (const { summary, facts } of games) {
    const start = summary.phases?.[1]
    const white = start == null ? undefined : summary.winPercent[start]
    if (white === undefined) continue
    const mine = facts.side === 'white' ? white : 100 - white
    const row = rows[mine >= better ? 'better' : mine <= worse ? 'worse' : 'equal']
    row.games.push(facts)
    row[facts.outcome]++
  }
  return rows
}

export type OpeningFigures = { games: number; mistakes: number; accuracy: number | null }

const COSTLY = new Set(['mistake', 'miss', 'blunder'])

/**
 * Per reviewed game, on average: your mistakes, misses and blunders before
 * the middlegame began, and your accuracy in the opening.
 */
export function openingFigures(games: { facts: GameFacts; summary: GameSummary }[]): OpeningFigures | null {
  if (!games.length) return null
  let mistakes = 0
  let accuracySum = 0
  let accuracyGames = 0
  for (const { facts, summary } of games) {
    const color = facts.side === 'white' ? 'w' : 'b'
    const end = summary.phases?.[0] ?? summary.labels.length
    for (let i = 0; i < end; i++) if (colorAt(summary, i) === color && COSTLY.has(labelAt(summary, i))) mistakes++
    const acc = summary.phaseAccuracy?.[color][0]
    if (acc != null) {
      accuracySum += acc
      accuracyGames++
    }
  }
  return { games: games.length, mistakes: mistakes / games.length, accuracy: accuracyGames ? accuracySum / accuracyGames : null }
}
