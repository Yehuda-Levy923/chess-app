import { describe, expect, it } from 'vitest'
import type { GameSummary } from '../review/summary'
import type { GameFacts, Outcome } from './facts'
import { endgameResults, highlights, openingFigures } from './highlights'

// Only the fields these figures read. Label letters: b best, m mistake, k book.
const facts = (o: Partial<GameFacts> & { outcome: Outcome }): GameFacts =>
  ({ id: 'g', side: 'white', rated: true, myRating: 1500, oppRatingBefore: 1500, opponent: 'x', endTime: 1, bookPlies: 0, ...o }) as GameFacts

const summary = (o: Partial<GameSummary>): GameSummary =>
  ({ firstColor: 'w', labels: 'bbbbbbbb', winPercent: Array(9).fill(50), phases: [4, 6], phaseAccuracy: { w: [90, 80, 70], b: [60, 50, 40] }, ...o }) as GameSummary

describe('highlights', () => {
  const games = [
    facts({ id: 'a', outcome: 'won', endTime: 1, myRating: 1510, oppRatingBefore: 1400 }),
    facts({ id: 'b', outcome: 'won', endTime: 2, myRating: 1530, oppRatingBefore: 1700, opponent: 'strong' }),
    facts({ id: 'c', outcome: 'lost', endTime: 3, myRating: 1520, oppRatingBefore: 1600 }),
    facts({ id: 'd', outcome: 'won', endTime: 4, myRating: 1528, oppRatingBefore: 1500 }),
    facts({ id: 'e', outcome: 'drawn', endTime: 5, myRating: 1528, oppRatingBefore: 1550 }),
  ]
  const h = highlights(games)

  it('finds the highest rating and when it was reached', () => {
    expect(h.highest).toEqual({ rating: 1530, time: 2 })
  })

  it('takes the best win by the rating the opponent had going in', () => {
    expect(h.bestWin).toEqual({ opponent: 'strong', rating: 1700, id: 'b' })
  })

  it('counts the longest run of wins in the order the games were played', () => {
    expect(highlights([...games].reverse()).bestStreak).toBe(2)
  })

  it('averages opponent ratings overall and by result', () => {
    expect(h.opponents).toEqual({ all: 1550, won: 1533, drawn: 1550, lost: 1600 })
  })

  it('leaves unrated games out of ratings', () => {
    expect(highlights([facts({ outcome: 'won', rated: false, myRating: 3000 })]).highest).toBeNull()
  })
})

describe('endgameResults', () => {
  // The endgame starts at ply 6; winPercent[6] is White's chance in that position.
  const at = (white: number) => summary({ winPercent: [50, 50, 50, 50, 50, 50, white, 50, 50] })

  it('groups games by where you stood as the endgame began, from your side', () => {
    const rows = endgameResults([
      { facts: facts({ outcome: 'won' }), summary: at(75), chessComAccuracy: null },
      { facts: facts({ outcome: 'drawn', side: 'black' }), summary: at(75), chessComAccuracy: null },
      { facts: facts({ outcome: 'lost' }), summary: at(50), chessComAccuracy: null },
    ])
    expect(rows.better.won).toBe(1)
    expect(rows.worse.drawn).toBe(1)
    expect(rows.equal.lost).toBe(1)
  })

  it('skips games that never reached an endgame', () => {
    const rows = endgameResults([{ facts: facts({ outcome: 'won' }), summary: summary({ phases: [4, null] }), chessComAccuracy: null }])
    expect(rows.better.games.length + rows.equal.games.length + rows.worse.games.length).toBe(0)
  })
})

describe('openingFigures', () => {
  it('counts your own mistakes before the middlegame and your opening accuracy', () => {
    // Plies 0-3 are the opening; White's moves there are plies 0 and 2, both mistakes. Ply 4's is in the middlegame.
    const f = openingFigures([{ facts: facts({ outcome: 'won' }), summary: summary({ labels: 'mmmbmbbb' }) }])
    expect(f).toEqual({ games: 1, mistakes: 2, accuracy: 90 })
  })

  it("reads Black's side as Black's", () => {
    const f = openingFigures([{ facts: facts({ outcome: 'won', side: 'black' }), summary: summary({ labels: 'mmmbmbbb' }) }])
    expect(f).toEqual({ games: 1, mistakes: 1, accuracy: 60 })
  })
})
