// Seven-segment figures, as a digital chess clock's LCD draws them: every
// segment is there all the time, faint, and the lit ones go dark.

const H = (y: number) => `10,${y} 16,${y - 6} 40,${y - 6} 46,${y} 40,${y + 6} 16,${y + 6}`
const V = (x: number, y1: number, y2: number) => `${x},${y1} ${x + 6},${y1 + 6} ${x + 6},${y2 - 6} ${x},${y2} ${x - 6},${y2 - 6} ${x - 6},${y1 + 6}`

const SEGMENTS: Record<string, string> = {
  a: H(8),
  b: V(48, 10, 48),
  c: V(48, 52, 90),
  d: H(92),
  e: V(8, 52, 90),
  f: V(8, 10, 48),
  g: H(50),
}

const LIT: Record<string, string> = {
  '0': 'abcdef',
  '1': 'bc',
  '2': 'abged',
  '3': 'abgcd',
  '4': 'fgbc',
  '5': 'afgcd',
  '6': 'afgedc',
  '7': 'abc',
  '8': 'abcdefg',
  '9': 'abfgcd',
  '-': 'g',
  '−': 'g',
  ' ': '',
}

/** `text` in segments: digits, a colon, a point, a minus and a space. `height` is in px. */
export function Seg({ text, height, label }: { text: string; height: number; label?: string }) {
  return (
    <span className="seg" style={{ height }} role="img" aria-label={label ?? text}>
      {[...text].map((c, i) =>
        c === ':' || c === '.' ? (
          <svg key={i} viewBox="0 0 22 100" width={height * 0.22} height={height} aria-hidden>
            {c === ':' ? (
              <>
                <rect x="5" y="28" width="12" height="12" />
                <rect x="5" y="62" width="12" height="12" />
              </>
            ) : (
              <rect x="5" y="86" width="12" height="12" />
            )}
          </svg>
        ) : c === '+' ? (
          <svg key={i} viewBox="0 0 56 100" width={height * 0.56} height={height} aria-hidden>
            <polygon points={SEGMENTS.g} />
            <rect x="22" y="30" width="12" height="40" />
          </svg>
        ) : (
          <svg key={i} viewBox="0 0 56 100" width={height * 0.56} height={height} aria-hidden>
            {Object.entries(SEGMENTS).map(([name, points]) => (
              <polygon key={name} points={points} className={(LIT[c] ?? '').includes(name) ? undefined : 'off'} />
            ))}
          </svg>
        ),
      )}
    </span>
  )
}
