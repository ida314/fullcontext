export const count = (tokens: number): string => Math.round(tokens).toLocaleString('en-US')

/** Where something begins, counted from 1. What is set apart begins before that, and its place is not known. */
export const startText = (start: number, isRough = false): string => (start < 1 ? '–' : `${isRough ? '~' : ''}${count(start)}`)

/** `~` marks a share of an exact total, or a plain estimate. */
export const tokensText = (tokens: number, isExact: boolean): string => `${isExact ? '' : '~'}${count(tokens)}`

export function percent(tokens: number, window: number): string {
  const share = window > 0 ? (100 * tokens) / window : 0
  return share > 0 && share < 0.1 ? '<0.1%' : `${share.toFixed(1)}%`
}

export function dollars(value: number | undefined): string {
  if (value === undefined) return 'no price'
  if (value === 0) return '$0'
  if (value < 0.001) return '<$0.001'
  return value < 1 ? `$${value.toFixed(3)}` : `$${value.toFixed(2)}`
}

/** An estimate, unless it is too small to be worth the mark. */
export const roughly = (value: number | undefined): string => dollars(value).replace(/^\$(?=0\.|[1-9])/, '~$')

export const signed = (tokens: number): string => (Math.round(tokens) === 0 ? 'no change' : `${tokens > 0 ? '+' : '−'}${count(Math.abs(tokens))}`)

export function clock(at: number, now: number): string {
  const when = new Date(at)
  const time = `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
  if (new Date(now).toDateString() === when.toDateString()) return time
  return `${when.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`
}

/** `2026-12-31` → `Dec 31` */
export const dayName = (table: { day: string } | undefined): string =>
  table === undefined ? '' : new Date(`${table.day}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

/** Whose prices a table holds, and of which day: `API list prices, Dec 31`. */
export const pricedBy = (table: { day: string; source?: string } | undefined): string => table?.source ?? `API list prices, ${dayName(table)}`

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

/** A path short enough to read: the home folder as `~`, and its middle dropped. */
export function shortPath(path: string, max = 56): string {
  const home = path.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~')
  if (home.length <= max) return home
  const names = home.split('/')
  let tail = names.pop() ?? ''
  while (names.length > 1 && tail.length + names.at(-1)!.length + names[0]!.length + 4 <= max) tail = `${names.pop()}/${tail}`
  return `${names[0]}/…/${tail}`.slice(-max)
}
