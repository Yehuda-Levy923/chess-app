import { describe, expect, it } from 'vitest'
import { isClosed } from './history'

const NOVEMBER = 'https://api.chess.com/pub/player/someone/games/2026/11'

describe('isClosed', () => {
  it('keeps a month open while chess.com can still add games to it', () => {
    // chess.com files a game under its month on the Pacific coast: one that ended
    // at 07:24 UTC on 1 December is in the November file.
    expect(isClosed(NOVEMBER, Date.UTC(2026, 10, 30, 21, 0))).toBe(false)
    expect(isClosed(NOVEMBER, Date.UTC(2026, 11, 1, 7, 30))).toBe(false)
  })

  it('closes a month once it has ended everywhere', () => {
    expect(isClosed(NOVEMBER, Date.UTC(2026, 11, 1, 12, 0))).toBe(true)
    expect(isClosed(NOVEMBER, Date.UTC(2027, 0, 15))).toBe(true)
  })

  it('rolls December over into the next year', () => {
    const december = 'https://api.chess.com/pub/player/someone/games/2026/12'
    expect(isClosed(december, Date.UTC(2026, 11, 31, 23, 0))).toBe(false)
    expect(isClosed(december, Date.UTC(2027, 0, 1, 12, 0))).toBe(true)
  })
})
