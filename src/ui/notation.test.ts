import { describe, expect, it } from 'vitest'
import { figurineParts } from './notation'

describe('figurineParts', () => {
  it('turns the leading piece letter into a figurine', () => {
    expect(figurineParts('Nxe5+')).toEqual(['', '♘', 'xe5+'])
  })

  it('leaves pawn moves and castling as they are', () => {
    expect(figurineParts('exd5')).toEqual(['exd5'])
    expect(figurineParts('O-O-O')).toEqual(['O-O-O'])
  })

  it('reads a b-file pawn move as a pawn, not a bishop', () => {
    expect(figurineParts('bxc3')).toEqual(['bxc3'])
    expect(figurineParts('Bxc3')).toEqual(['', '♗', 'xc3'])
  })

  it('reads a piece after a move number', () => {
    expect(figurineParts('12...Nc3')).toEqual(['12...', '♘', 'c3'])
  })

  it('shows the promoted piece as a figurine', () => {
    expect(figurineParts('e8=Q#')).toEqual(['e8=', '♕', '#'])
  })
})
