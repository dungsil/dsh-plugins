import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listRepoFiles } from './files.mjs'

export const ICON_DIR = 'tools/ui/src/icons'

export const ROOT_ATTRIBUTES = {
  xmlns: 'http://www.w3.org/2000/svg',
  width: '24',
  height: '24',
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': 'true',
}

export const SHAPE_ATTRIBUTES = {
  path: ['d'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polygon: ['points'],
  polyline: ['points'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
}

/** Stroke centres must stay inside [2, 22] so a 2px stroke keeps 1px of padding. */
export const SAFE_MIN = 2
export const SAFE_MAX = 22
const FILE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.svg$/u
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/giu

/** Parses the small SVG subset used for icons into a flat element tree. */
export function parseSvg(source) {
  const root = { name: '#document', attributes: {}, children: [] }
  const stack = [root]
  const errors = []
  const tag =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/gu
  for (const match of source.matchAll(tag)) {
    const [whole, closing, name, attributeText, selfClosing, text, stray] = match
    if (whole.startsWith('<!--') || whole.startsWith('<?')) continue
    if (text !== undefined) {
      if (text.trim() !== '') errors.push(`텍스트 노드를 둘 수 없습니다: ${text.trim().slice(0, 20)}`)
      continue
    }
    if (stray !== undefined) {
      errors.push('SVG 태그를 해석할 수 없습니다.')
      break
    }
    if (closing) {
      if (stack.length === 1 || stack.at(-1).name !== name) {
        errors.push(`닫는 태그 </${name}>가 짝이 맞지 않습니다.`)
        break
      }
      stack.pop()
      continue
    }
    const attributes = {}
    for (const [, key, double, single] of attributeText.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
      attributes[key] = double ?? single
    }
    const element = { name, attributes, children: [] }
    stack.at(-1).children.push(element)
    if (!selfClosing) stack.push(element)
  }
  if (stack.length > 1 && errors.length === 0) errors.push(`<${stack.at(-1).name}>가 닫히지 않았습니다.`)
  return { root, errors }
}

/** Returns the absolute end points of every path segment (control points excluded). */
export function pathEndpoints(d) {
  const tokens = []
  const token = /([MLHVCSQTAZ])|([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)|([\s,]+)|(.)/giu
  for (const [, command, number, , invalid] of d.matchAll(token)) {
    if (invalid !== undefined) throw new Error(`path에 해석할 수 없는 문자가 있습니다: ${invalid}`)
    if (command !== undefined) tokens.push(command)
    else if (number !== undefined) tokens.push(number)
  }
  const arity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 }
  const points = []
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  let command = ''
  let index = 0
  const isCommand = (value) => /^[a-z]$/iu.test(value)
  while (index < tokens.length) {
    if (isCommand(tokens[index])) {
      command = tokens[index++]
    } else if (command === '') {
      throw new Error('path가 명령 없이 시작합니다.')
    }
    const upper = command.toUpperCase()
    const relative = command !== upper
    if (upper === 'Z') {
      x = startX
      y = startY
      // Z takes no arguments; a number right after it would never be consumed.
      if (index < tokens.length && !isCommand(tokens[index])) throw new Error('Z 명령 뒤에는 인자를 둘 수 없습니다.')
      continue
    }
    const args = []
    while (args.length < arity[upper]) {
      const value = tokens[index]
      if (value === undefined || isCommand(value)) throw new Error(`${command} 명령의 인자가 부족합니다.`)
      // Arc flags may be written without separators, e.g. `a1 1 0 01 4 4`.
      if (upper === 'A' && (args.length === 3 || args.length === 4) && value.length > 1 && /^[01]/u.test(value)) {
        args.push(Number(value[0]))
        tokens[index] = value.slice(1)
        continue
      }
      args.push(Number(value))
      index++
    }
    if (upper === 'H') x = relative ? x + args[0] : args[0]
    else if (upper === 'V') y = relative ? y + args[0] : args[0]
    else {
      const [endX, endY] = args.slice(-2)
      x = relative ? x + endX : endX
      y = relative ? y + endY : endY
    }
    if (upper === 'M') {
      startX = x
      startY = y
      command = relative ? 'l' : 'L'
    }
    points.push([x, y])
  }
  return points
}

function numbers(value) {
  return [...(value ?? '').matchAll(NUMBER)].map(([text]) => Number(text))
}

function pairs(value) {
  const values = numbers(value)
  const result = []
  for (let index = 0; index + 1 < values.length; index += 2) result.push([values[index], values[index + 1]])
  return result
}

function round(value) {
  return Math.round(value * 1000) / 1000
}

/** Returns the axis-aligned extents of a shape's stroke centre line. */
function shapeBounds(element) {
  const a = element.attributes
  const n = (key) => Number(a[key] ?? 0)
  switch (element.name) {
    case 'circle':
      return [
        [n('cx') - n('r'), n('cy') - n('r')],
        [n('cx') + n('r'), n('cy') + n('r')],
      ]
    case 'ellipse':
      return [
        [n('cx') - n('rx'), n('cy') - n('ry')],
        [n('cx') + n('rx'), n('cy') + n('ry')],
      ]
    case 'rect':
      return [
        [n('x'), n('y')],
        [n('x') + n('width'), n('y') + n('height')],
      ]
    case 'line':
      return [
        [n('x1'), n('y1')],
        [n('x2'), n('y2')],
      ]
    case 'polygon':
    case 'polyline':
      return pairs(a.points)
    case 'path':
      return pathEndpoints(a.d ?? '')
    default:
      return []
  }
}

/** Returns Korean violation messages for one icon file. */
export function checkIconSvg(fileName, source) {
  const errors = []
  if (!FILE_NAME.test(fileName)) errors.push('파일명은 도형을 설명하는 영어 lower-kebab-case로 씁니다.')
  const { root, errors: parseErrors } = parseSvg(source)
  if (parseErrors.length > 0) return [...errors, ...parseErrors]
  const [svg, ...others] = root.children
  if (!svg || svg.name !== 'svg' || others.length > 0) return [...errors, '루트에는 <svg> 요소 하나만 둡니다.']

  for (const [key, expected] of Object.entries(ROOT_ATTRIBUTES)) {
    if (!(key in svg.attributes)) errors.push(`<svg>에 ${key}="${expected}" 속성이 없습니다.`)
    else if (svg.attributes[key] !== expected) {
      errors.push(`<svg>의 ${key}는 "${expected}"여야 합니다(현재 "${svg.attributes[key]}").`)
    }
  }
  for (const key of Object.keys(svg.attributes)) {
    if (!(key in ROOT_ATTRIBUTES)) errors.push(`<svg>에 ${key} 속성을 두지 않습니다.`)
  }

  for (const element of svg.children) {
    const allowed = SHAPE_ATTRIBUTES[element.name]
    if (!allowed) {
      errors.push(
        `<${element.name}>는 쓸 수 없습니다. 기본 도형(${Object.keys(SHAPE_ATTRIBUTES).join(', ')})만 씁니다.`
      )
      continue
    }
    if (element.children.length > 0) errors.push(`<${element.name}> 안에 다른 요소를 두지 않습니다.`)
    for (const [key, value] of Object.entries(element.attributes)) {
      if (!allowed.includes(key)) {
        errors.push(`<${element.name}>에 ${key} 속성을 두지 않습니다. 좌표·크기 속성(${allowed.join(', ')})만 씁니다.`)
        continue
      }
      const precise = (value.match(NUMBER) ?? []).find((text) => /\.\d{4,}/u.test(text))
      if (precise) errors.push(`<${element.name}> ${key}의 ${precise}는 소수점 세 자리를 넘습니다.`)
    }

    if (element.name === 'rect') {
      const width = Number(element.attributes.width)
      const height = Number(element.attributes.height)
      const radius = element.attributes.rx ?? element.attributes.ry
      const expected = Math.min(width, height) >= 8 ? 2 : 1
      if ('rx' in element.attributes && 'ry' in element.attributes && element.attributes.rx !== element.attributes.ry) {
        errors.push('<rect>의 rx와 ry는 같아야 합니다.')
      } else if (radius === undefined || Number(radius) !== expected) {
        errors.push(`<rect> 모서리 반경은 ${expected}이어야 합니다(8px 이상이면 2, 미만이면 1).`)
      }
    }

    let points
    try {
      points = shapeBounds(element)
    } catch (error) {
      errors.push(error.message)
      continue
    }
    const outside = points.find(([x, y]) => [x, y].some((value) => round(value) < SAFE_MIN || round(value) > SAFE_MAX))
    if (outside) {
      errors.push(
        `<${element.name}>가 선을 포함해 1px 여백 밖으로 나갑니다(${round(outside[0])}, ${round(outside[1])}). 좌표는 ${SAFE_MIN}~${SAFE_MAX} 안에 둡니다.`
      )
    }
  }
  return errors
}

/** Plugin sources must reuse tools/ui icons instead of shipping their own SVG files. */
export function checkSvgPlacement(files) {
  return files
    .filter((file) => /^packages\/[^/]+\/src\/.*\.svg$/iu.test(file))
    .map((file) => ({ file, message: `아이콘 SVG는 ${ICON_DIR}에 두고 @dungsil/dsh-ui로 내보내 재사용합니다.` }))
}

/** Judgment the checks cannot make, shown only when an icon rule fails (replaces the former creating-icons skill). */
export const ICON_GUIDANCE =
  'DSH primitives에 같은 의미의 아이콘이 있으면 새로 그리지 않고 tools/ui/src/icons.ts에서 재노출합니다. ' +
  '새로 그릴 때는 https://lucide.dev/guide/design/icon-design-guide 를 따르고 주변 아이콘과 시각적 중심·부피·밀도를 맞춥니다.'

export function runIcons(root) {
  const files = listRepoFiles(root)
  const violations = checkSvgPlacement(files)
  for (const file of files) {
    const match = /^tools\/ui\/src\/icons\/([^/]+\.svg)$/iu.exec(file)
    if (!match) continue
    for (const message of checkIconSvg(match[1], readFileSync(join(root, file), 'utf8'))) {
      violations.push({ file, message })
    }
  }
  if (violations.length > 0) violations.push({ file: ICON_DIR, message: ICON_GUIDANCE })
  return violations
}
