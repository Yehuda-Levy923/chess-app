// Figurine algebraic notation, as chess books print it: ♘f3, exd8=♕+, 12.♘c3.
// The outline figurines are used for both sides, the way books do.

const FIGURINE: Record<string, string> = { K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘' }

/** "Nxe5+" -> ["♘", "xe5+"]; "e8=Q#" -> ["", "e8=", "♕", "#"]. Even indexes are text, odd ones figurines. */
export function figurineParts(san: string): string[] {
  const parts: string[] = []
  let text = ''
  for (let i = 0; i < san.length; i++) {
    const c = san[i]
    // A piece letter only starts a move (also after a move number's dot) or follows "=" (a promotion); files are lower case.
    if (FIGURINE[c] && (i === 0 || san[i - 1] === '=' || san[i - 1] === '.')) {
      parts.push(text, FIGURINE[c])
      text = ''
    } else text += c
  }
  parts.push(text)
  return parts
}

export function San({ san }: { san: string }) {
  return (
    <span className="san" aria-label={san}>
      {figurineParts(san).map((p, i) =>
        i % 2 ? (
          <span key={i} className="fig" aria-hidden>
            {p}
          </span>
        ) : (
          p && (
            <span key={i} aria-hidden>
              {p}
            </span>
          )
        ),
      )}
    </span>
  )
}
