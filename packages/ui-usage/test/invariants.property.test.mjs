import assert from 'node:assert/strict'
import test from 'node:test'
import fc from 'fast-check'
import { isValidDateRange, maxRangeDays } from '../src/protocol.ts'

const DAY = 86_400_000
const format = (time) => new Date(time).toISOString().slice(0, 10)
const parse = (value) => Date.parse(`${value}T00:00:00Z`)

// 1970..2099 keeps every generated day a four-digit real calendar date.
const day = fc
  .date({ min: new Date('1970-01-01T00:00:00Z'), max: new Date('2099-12-31T00:00:00Z'), noInvalidDate: true })
  .map((value) => Date.parse(format(value.getTime()) + 'T00:00:00Z'))

await test('임의의 문자열 두 개에도 날짜 범위 검증은 예외 없이 불리언을 돌려준다', () => {
  fc.assert(
    fc.property(fc.string(), fc.string(), (start, end) => {
      assert.equal(typeof isValidDateRange(start, end), 'boolean')
    }),
    { numRuns: 300 }
  )
})

await test('시작일에서 양 끝을 포함한 일수가 1일 이상 366일 이하일 때만 유효하다', () => {
  fc.assert(
    fc.property(day, fc.integer({ min: 0, max: 400 }), (start, offset) => {
      const end = start + offset * DAY
      assert.equal(isValidDateRange(format(start), format(end)), offset + 1 <= maxRangeDays)
    }),
    { numRuns: 300 }
  )
})

const pad = (value, width) => String(value).padStart(width, '0')
const dateLike = fc
  .tuple(fc.integer({ min: 0, max: 9999 }), fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 32 }))
  .map(([year, month, date]) => `${pad(year, 4)}-${pad(month, 2)}-${pad(date, 2)}`)

await test('유효한 범위의 두 날짜는 정규 형식의 실제 달력 날짜이고 시작일이 종료일보다 늦지 않다', () => {
  fc.assert(
    fc.property(day, fc.integer({ min: 0, max: 400 }), fc.boolean(), dateLike, (start, offset, corrupt, garbage) => {
      const begin = format(start)
      const end = corrupt ? garbage : format(start + offset * DAY)
      fc.pre(isValidDateRange(begin, end))
      assert.match(begin, /^\d{4}-\d{2}-\d{2}$/u)
      assert.match(end, /^\d{4}-\d{2}-\d{2}$/u)
      assert.equal(format(parse(begin)), begin)
      assert.equal(format(parse(end)), end)
      assert.ok(parse(begin) <= parse(end))
    }),
    { numRuns: 300 }
  )
})

await test('여러 날에 걸친 유효한 범위는 시작일과 종료일을 맞바꾸면 유효하지 않다', () => {
  fc.assert(
    fc.property(day, fc.integer({ min: 1, max: 365 }), (start, offset) => {
      const end = start + offset * DAY
      assert.equal(isValidDateRange(format(start), format(end)), true)
      assert.equal(isValidDateRange(format(end), format(start)), false)
    }),
    { numRuns: 200 }
  )
})

await test('2월 29일은 윤년에만 실제 날짜로 인정한다', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1900, max: 2100 }), (year) => {
      const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
      assert.equal(isValidDateRange(`${year}-02-29`, `${year}-03-01`), leap)
    }),
    { numRuns: 201 }
  )
})

await test('형식이 정확한 날짜만 인정하고 시각이 붙은 문자열은 거부한다', () => {
  fc.assert(
    fc.property(day, (value) => {
      const date = format(value)
      assert.equal(isValidDateRange(date, date), true)
      for (const suffix of ['T00:00:00Z', ' ', '0', '\n']) {
        assert.equal(isValidDateRange(date + suffix, date), false)
        assert.equal(isValidDateRange(date, date + suffix), false)
      }
    }),
    { numRuns: 100 }
  )
})
