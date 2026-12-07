import { describe, expect, it, vi } from 'vitest'

// The hook is the only moving part: pin it to each state the component sees.
const now = vi.hoisted(() => ({ value: null as number | null }))
vi.mock('@/lib/live-hooks', () => ({ useNow: () => now.value }))

import { LiveAge } from './LiveAge'

const AT = Date.parse('2026-12-07T00:00:00Z')
const text = () => (LiveAge({ at: AT, initial: 'server text' }) as { props: { children: string } }).props.children

describe('LiveAge', () => {
  it('first render: the age the server rendered, so hydration matches', () => {
    now.value = null
    expect(text()).toBe('server text')
  })

  it('then the age at each tick', () => {
    now.value = AT + 42_000
    expect(text()).toBe('42s ago')
    now.value = AT + 3 * 60_000
    expect(text()).toBe('3m ago')
  })
})
