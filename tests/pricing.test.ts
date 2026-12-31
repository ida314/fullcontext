import { describe, expect, test } from 'claude-code/testing'

import { driftOf } from '../src/money.ts'
import { parsePricing, ratesFor } from '../src/pricing.ts'
import { SHIPPED } from '../src/shipped-prices.ts'
import { PAGE } from './pricing-page.ts'

const table = parsePricing(PAGE, '2026-12-31')
const billing = (model: string, more = {}) => ({ model, isFast: false, isUsOnly: false, promptTokens: 50_000, ...more })

describe('the price reader', () => {
  test('reads every rate of a model', () => {
    expect(ratesFor(table, billing('claude-opus-5-6'))).toEqual({ input: 4, write5m: 5, write1h: 8, read: 0.2, output: 20 })
    expect(ratesFor(table, billing('claude-opus-4-1-20250805'))?.output).toBe(75)
  })

  test('tells long prompts, fast mode and US-only requests apart', () => {
    expect(ratesFor(table, billing('claude-haiku-5-5'))?.input).toBe(0.1)
    expect(ratesFor(table, billing('claude-haiku-5-5', { promptTokens: 200_000 }))?.input).toBe(0.5)
    expect(ratesFor(table, billing('claude-opus-5-6', { isFast: true }))).toEqual({ input: 8, write5m: 10, write1h: 16, read: 0.4, output: 40 })
    expect(ratesFor(table, billing('claude-sonnet-5-6', { isUsOnly: true }))?.output.toFixed(6)).toBe('11.000000')
  })

  test('gives no price rather than a guess', () => {
    expect(ratesFor(table, billing('claude-opus-9'))).toBeUndefined()
    expect(ratesFor(table, billing('some-other-model'))).toBeUndefined()
  })

  test('refuses a page that no longer looks right', () => {
    const broken = {
      'no table': PAGE.replace(/^\|.*$/gm, ''),
      'a column gone': PAGE.replace('| 1h cache writes ', ''),
      'a web page': '<!doctype html><html><body>Pricing</body></html>',
      'no amounts': PAGE.replace(/\$[\d.]+/g, 'contact us'),
      'rates in the wrong columns': PAGE.replace('| Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |', '| Output tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Base input tokens |'),
      nothing: '',
    }
    for (const page of Object.values(broken)) expect(parsePricing(page, '2026-12-31')).toBeUndefined()
  })

  test('ships prices for the models in use', () => {
    for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']) {
      expect(ratesFor(SHIPPED, billing(model))).toEqual(ratesFor(table, billing(model)))
    }
  })
})

describe('the comparison with Claude Code’s own figure', () => {
  test('says nothing until there is enough to go by, or where one step agrees', () => {
    expect(driftOf([1.5, 1.5, 1.5])).toBeUndefined()
    expect(driftOf([0, 2.6, 1.004, 3])).toBeUndefined()
  })

  test('takes the step with the least else in it', () => {
    expect(driftOf([1.9, 1.25, 1.25, 4])).toBe(1.25)
  })
})
