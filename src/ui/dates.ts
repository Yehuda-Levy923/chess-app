// toLocaleDateString builds a new formatter on every call, which costs most of
// a second across a chart's worth of tooltips; one shared formatter doesn't.
const dayMonthYear = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** "7 Oct 2026" */
export function formatDate(seconds: number): string {
  return dayMonthYear.format(seconds * 1000)
}
