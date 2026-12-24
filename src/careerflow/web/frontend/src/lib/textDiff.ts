export interface DiffPart {
  kind: 'same' | 'added' | 'removed'
  text: string
}

const TOKENS = /[A-Za-z0-9][A-Za-z0-9.+#_%-]*|\s+|[\s\S]/gu

/** Word-level diff: Chinese by character, English words and numbers as a whole. Pure. */
export function diffText(before: string, after: string): DiffPart[] {
  const a = before.match(TOKENS) || []
  const b = after.match(TOKENS) || []
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  const parts: DiffPart[] = []
  const push = (kind: DiffPart['kind'], text: string) => {
    const last = parts[parts.length - 1]
    if (last?.kind === kind) last.text += text
    else parts.push({ kind, text })
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push('same', a[i])
      i++
      j++
    } else if (i < a.length && (j === b.length || table[i + 1][j] >= table[i][j + 1])) {
      push('removed', a[i++])
    } else {
      push('added', b[j++])
    }
  }
  return parts
}
