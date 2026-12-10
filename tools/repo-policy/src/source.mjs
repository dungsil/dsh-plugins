const REGEX_PREFIX_KEYWORDS = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])

/**
 * Replaces comment, string, template-text and regular-expression contents with spaces so that call
 * patterns inside fixtures are not mistaken for code. Delimiters, newlines and offsets are preserved.
 */
export function maskNonCode(source) {
  const out = source.split('')
  const length = source.length
  const blank = (from, to) => {
    for (let index = from; index < to && index < length; index++) {
      if (out[index] !== '\n') out[index] = ' '
    }
  }
  const templates = []
  let index = 0
  let previous = ''
  let word = ''

  const scanTemplateText = () => {
    const start = index
    while (index < length) {
      const char = source[index]
      if (char === '\\') {
        index += 2
      } else if (char === '`') {
        blank(start, index)
        index++
        previous = 'a'
        word = ''
        return
      } else if (char === '$' && source[index + 1] === '{') {
        blank(start, index)
        index += 2
        templates.push(0)
        previous = '{'
        word = ''
        return
      } else {
        index++
      }
    }
    blank(start, length)
  }

  while (index < length) {
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', index)
      const stop = end === -1 ? length : end
      blank(index, stop)
      index = stop
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2)
      const stop = end === -1 ? length : end + 2
      blank(index, stop)
      index = stop
      continue
    }
    if (char === "'" || char === '"') {
      const start = ++index
      while (index < length && source[index] !== char && source[index] !== '\n') {
        index += source[index] === '\\' ? 2 : 1
      }
      blank(start, index)
      index++
      previous = 'a'
      word = ''
      continue
    }
    if (char === '`') {
      index++
      scanTemplateText()
      continue
    }
    if (char === '}' && templates.length > 0 && templates.at(-1) === 0) {
      templates.pop()
      index++
      scanTemplateText()
      continue
    }
    if (char === '/' && (REGEX_PREFIX_KEYWORDS.has(word) || !/^[a)\]}]$/u.test(previous))) {
      const start = ++index
      let inClass = false
      while (index < length && source[index] !== '\n') {
        const current = source[index]
        if (current === '\\') {
          index += 2
          continue
        }
        if (current === '[') inClass = true
        else if (current === ']') inClass = false
        else if (current === '/' && !inClass) break
        index++
      }
      blank(start, index)
      index++
      while (index < length && /[a-z]/iu.test(source[index])) index++
      previous = 'a'
      word = ''
      continue
    }
    if (/[\w$]/u.test(char)) {
      const start = index
      while (index < length && /[\w$]/u.test(source[index])) index++
      word = source.slice(start, index)
      previous = 'a'
      continue
    }
    if (templates.length > 0 && char === '{') templates[templates.length - 1]++
    if (templates.length > 0 && char === '}') templates[templates.length - 1]--
    if (!/\s/u.test(char)) {
      previous = char
      word = ''
    }
    index++
  }
  return out.join('')
}
