// A conservative line-based reader for the Cordis patch dialect.
// Goal: never execute `!!js` expressions, never touch the profile, and extract
// enough structure (entry ids, target names, disabled flags, group children)
// to decide whether a community plugin's patch layer would touch the host.

function stripComment(line) {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle) inDouble = !inDouble
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/u.test(line[i - 1]))) {
      return line.slice(0, i)
    }
  }
  return line
}

function unquote(value) {
  const v = value.trim()
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1)
  }
  return v
}

function splitInlineList(inner) {
  const items = []
  let cur = ''
  let depth = 0
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    if (ch === '"' && !inSingle) inDouble = !inDouble
    if (!inSingle && !inDouble) {
      if (ch === '[' || ch === '{') depth++
      if (ch === ']' || ch === '}') depth--
      if (ch === ',' && depth === 0) { items.push(cur); cur = ''; continue }
    }
    cur += ch
  }
  if (cur.trim() !== '') items.push(cur)
  return items.map(s => s.trim()).filter(Boolean)
}

function parseScalarOrInline(raw) {
  const text = raw.trim()
  if (text.startsWith('[') && text.endsWith(']')) {
    return splitInlineList(text.slice(1, -1)).map(parseScalarOrInline)
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const obj = {}
    for (const pair of splitInlineList(text.slice(1, -1))) {
      const idx = pair.indexOf(':')
      if (idx < 0) continue
      const key = unquote(pair.slice(0, idx).trim())
      obj[key] = parseScalarOrInline(pair.slice(idx + 1))
    }
    return obj
  }
  if (text.startsWith('!!js ')) return { __js: text.slice(5).trim() }
  const u = unquote(text)
  if (u === 'true') return true
  if (u === 'false') return false
  if (u === 'null' || u === '~') return null
  return u
}

function splitKeyValue(text) {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle) inDouble = !inDouble
    else if (ch === ':' && !inSingle && !inDouble) {
      const next = text[i + 1]
      if (next === undefined || /\s/u.test(next)) {
        return [unquote(text.slice(0, i).trim()), text.slice(i + 1).trim()]
      }
    }
  }
  return null
}

/**
 * Parse a YAML patch list into JS values (strings, numbers, booleans, arrays, plain objects).
 * Throws on malformed structure so callers fail closed ("unreadable patch" -> warning/red line).
 */
export function parsePatchYaml(source) {
  const rawLines = String(source ?? '').replace(/\r\n/g, '\n').split('\n')
  const lines = []
  rawLines.forEach((raw, index) => {
    if (/^\s*---\s*$/u.test(raw)) return
    const clean = stripComment(raw).replace(/\s+$/u, '')
    if (clean.trim() === '' || /^\s*\.\.\.\s*$/u.test(clean)) return
    const indent = clean.match(/^ */u)[0].length
    if (/\t/u.test(clean.slice(0, indent))) {
      const err = new Error(`Tab indentation is not supported at line ${index + 1}`)
      err.line = index + 1
      throw err
    }
    lines.push({ indent, text: clean.slice(indent), line: index + 1 })
  })
  if (lines.length === 0) return []
  let cursor = 0

  function parseBlock(indent) {
    if (cursor >= lines.length) return null
    if (lines[cursor].indent < indent) return null
    const isSeq = lines[cursor].text.startsWith('- ') || lines[cursor].text === '-'
    const result = isSeq ? [] : {}
    while (cursor < lines.length) {
      const item = lines[cursor]
      if (item.indent < indent) break
      if (item.indent > indent) {
        const err = new Error(`Unexpected indentation at line ${item.line}`)
        err.line = item.line
        throw err
      }
      const seqHere = item.text.startsWith('- ') || item.text === '-'
      if (seqHere !== isSeq) {
        const err = new Error(`Mixed sequence/mapping at line ${item.line}`)
        err.line = item.line
        throw err
      }
      cursor++
      if (isSeq) {
        const rest = item.text === '-' ? '' : item.text.slice(2).trim()
        if (rest === '') {
          result.push(cursor < lines.length && lines[cursor].indent > indent ? parseBlock(lines[cursor].indent) : null)
          continue
        }
        if (/^(?:!!js\s+)?[|>][+-]?[1-9]?$/u.test(rest)) {
          result.push(parseScalarOrInline('null'))
          result[result.length - 1] = { value: readBlockScalar(rest, indent) }
          continue
        }
        const kv = splitKeyValue(rest)
        if (kv === null) {
          result.push(parseScalarOrInline(rest))
          // Follow-up deeper keys on a scalar array item are malformed in our subset.
          if (cursor < lines.length && lines[cursor].indent > indent) {
            const err = new Error(`Unexpected nested block at line ${lines[cursor].line}`)
            err.line = lines[cursor].line
            throw err
          }
        } else {
          const obj = {}
          assignKeyValue(obj, kv[0], kv[1], item.line, indent + 2)
          if (cursor < lines.length && lines[cursor].indent > indent) {
            Object.assign(obj, parseBlock(lines[cursor].indent))
          }
          result.push(obj)
        }
      } else {
        const kv = splitKeyValue(item.text)
        if (kv === null) {
          const err = new Error(`Expected key: value at line ${item.line}`)
          err.line = item.line
          throw err
        }
        assignKeyValue(result, kv[0], kv[1], item.line, indent)
      }
    }
    return result
  }

  function readBlockScalar(valueText, parentIndent) {
    // Folded (`>`) or literal (`|`) block scalar, with optional chomping (`-` / `+`)
    // and indentation indicator (`1`..`9`). Content is treated as opaque text.
    const folded = valueText.startsWith('>')
    const parts = []
    let blockIndent = -1
    while (cursor < lines.length) {
      const item = lines[cursor]
      if (item.indent <= parentIndent) break
      if (blockIndent === -1) blockIndent = item.indent
      parts.push(item.text)
      cursor++
    }
    void blockIndent
    return (folded ? parts.join(' ') : parts.join('\n')).trim()
  }

  function assignKeyValue(target, key, valueText, lineNumber, parentIndent) {
    if (valueText !== '') {
      if (/^(?:!!js\s+)?[|>][+-]?[1-9]?$/u.test(valueText)) {
        const prefix = valueText.startsWith('!!js') ? '!!js ' : ''
        const rawBody = readBlockScalar(valueText.replace('!!js', '').trim(), parentIndent)
        target[key] = prefix ? { __js: rawBody } : rawBody
      } else {
        target[key] = parseScalarOrInline(valueText)
      }
      return
    }
    if (cursor < lines.length && (lines[cursor].indent > parentIndent || (lines[cursor].indent === parentIndent && (lines[cursor].text.startsWith('- ') || lines[cursor].text === '-')))) {
      target[key] = parseBlock(lines[cursor].indent)
    } else {
      target[key] = null
      void lineNumber
    }
  }

  const value = parseBlock(lines[0].indent)
  if (cursor < lines.length) {
    const err = new Error(`Unparsed content at line ${lines[cursor].line}`)
    err.line = lines[cursor].line
    throw err
  }
  return value
}
