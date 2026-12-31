/** JSON with sorted keys and no spaces: the form Claude Code hashes its request records in. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const object = value as Record<string, unknown>
  const fields: string[] = []
  for (const key of Object.keys(object).sort()) {
    if (object[key] !== undefined) fields.push(`${JSON.stringify(key)}:${canonical(object[key])}`)
  }
  return `{${fields.join(',')}}`
}

const encoder = new TextEncoder()

export async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
  let hex = ''
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0')
  return hex
}

/** One line of plain text: no line breaks, control characters or runs of spaces. */
export function oneLine(text: string, max = 160): string {
  const clean = text.slice(0, max * 3).replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean
}
