/**
 * A local token estimate. The API reports exact totals per request but not per
 * block, so these figures only decide how an exact total is divided; the ledger
 * then scales them to it.
 *
 * The weights were fitted by least squares to about 3,600 recorded steps whose
 * exact size is known. On steps held out of the fit the median error was 5%
 * (four characters per token: 43%).
 */
type Weights = {
  lower: number; upper: number; digit: number; newline: number; punct: number
  other: number; indent: number; word: number; block: number
}

/** Text the model reads: messages, tool outputs, reminders. */
const READ: Weights = { lower: 0.246, upper: 0.993, digit: 0.998, newline: 1.354, punct: 0.793, other: 0.545, indent: 0.848, word: 0.443, block: 5.2 }
/** Text the model wrote: replies and tool-call arguments. */
const WROTE: Weights = { lower: 0.299, upper: 0.79, digit: 1.388, newline: 0, punct: 1.009, other: 2.665, indent: 0, word: 0, block: 26 }

function weigh(text: string, w: Weights): number {
  let lower = 0, upper = 0, digit = 0, newline = 0, punct = 0, other = 0, indent = 0, word = 0
  let wasLetter = false, spaces = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    const isLower = c >= 97 && c <= 122
    const isLetter = isLower || (c >= 65 && c <= 90)
    if (isLetter) {
      if (isLower) lower++
      else upper++
      if (!wasLetter) word++
    } else if (c >= 48 && c <= 57) digit++
    else if (c === 10) newline++
    else if (c !== 32 && c !== 9 && c !== 13) {
      if (c < 128) punct++
      else if (c < 0xdc00 || c > 0xdfff) other++
    }
    if (c === 32 || c === 9) {
      if (++spaces === 2) indent++
    } else spaces = 0
    wasLetter = isLetter
  }
  return lower * w.lower + upper * w.upper + digit * w.digit + newline * w.newline
    + punct * w.punct + other * w.other + indent * w.indent + word * w.word
}

export const readTokens = (text: string): number => weigh(text, READ) + READ.block
export const wroteTokens = (text: string): number => weigh(text, WROTE) + WROTE.block
/** Text inside a larger block: no per-block overhead. */
export const partTokens = (text: string): number => weigh(text, READ)

/** Pixels of a base64 PNG, JPEG, GIF or WebP, read from its header. */
export function imageSize(base64: string): { width: number; height: number } | undefined {
  let bytes: Uint8Array
  try {
    const raw = atob(base64.slice(0, 87_380).replace(/=+$/, '').replace(/[^A-Za-z0-9+/]/g, ''))
    bytes = Uint8Array.from(raw, c => c.charCodeAt(0))
  } catch {
    return undefined
  }
  const at = (i: number) => bytes[i] ?? 0
  const be = (i: number) => (at(i) << 8) | at(i + 1)
  const le = (i: number) => at(i) | (at(i + 1) << 8)
  if (at(0) === 0x89 && at(1) === 0x50) return { width: be(18), height: be(22) }
  if (at(0) === 0x47 && at(1) === 0x49) return { width: le(6), height: le(8) }
  if (at(0) === 0x52 && at(8) === 0x57 && at(12) === 0x56 && at(15) === 0x58)
    return { width: 1 + le(24), height: 1 + le(27) }
  if (at(0) === 0xff && at(1) === 0xd8) {
    for (let i = 2; i + 9 < bytes.length;) {
      if (at(i) !== 0xff) { i++; continue }
      const marker = at(i + 1)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { width: be(i + 7), height: be(i + 5) }
      i += 2 + be(i + 2)
    }
  }
  return undefined
}

/** An image costs about a token per 750 pixels. */
export function imageTokens(base64: string | undefined): number {
  const size = base64 === undefined ? undefined : imageSize(base64)
  if (size === undefined || size.width * size.height === 0) return 1500
  return Math.min(4800, Math.max(50, (size.width * size.height) / 750))
}
