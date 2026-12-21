import { describe, expect, it } from 'vitest'
import { mapLimit, RWLock, Semaphore } from './concurrency'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => { resolve = r })
  return { promise, resolve }
}

describe('RWLock', () => {
  it('여러 읽기를 동시에 실행한다', async () => {
    const lock = new RWLock()
    const gate = deferred()
    let active = 0
    let maxActive = 0

    const tasks = [1, 2, 3].map((id) =>
      lock.read(async () => {
        active++
        maxActive = Math.max(maxActive, active)
        await gate.promise
        active--
        return id
      }),
    )

    await Promise.resolve()
    expect(active).toBe(3)
    expect(maxActive).toBe(3)
    gate.resolve()
    expect(await Promise.all(tasks)).toEqual([1, 2, 3])
  })

  it('쓰기는 실행 중인 읽기가 끝날 때까지 기다리고 단독으로 실행한다', async () => {
    const lock = new RWLock()
    const readGate = deferred()
    const writeGate = deferred()
    const events: string[] = []
    let activeReaders = 0
    let activeWriters = 0

    const r1 = lock.read(async () => {
      activeReaders++
      events.push('r1:start')
      await readGate.promise
      events.push('r1:end')
      activeReaders--
    })

    const w1 = lock.write(async () => {
      expect(activeReaders).toBe(0)
      expect(activeWriters).toBe(0)
      activeWriters++
      events.push('w1:start')
      await writeGate.promise
      events.push('w1:end')
      activeWriters--
    })

    // 대기 중인 쓰기 뒤에 들어온 읽기는 쓰기 완료 전까지 끼어들지 못한다 (쓰기 기아 방지).
    const r2 = lock.read(async () => {
      expect(activeWriters).toBe(0)
      events.push('r2:start')
    })

    const r3 = lock.read(async () => {
      expect(activeWriters).toBe(0)
      events.push('r3:start')
    })

    await Promise.resolve()
    expect(events).toEqual(['r1:start'])

    readGate.resolve()
    await r1
    await Promise.resolve()
    expect(events).toEqual(['r1:start', 'r1:end', 'w1:start'])

    writeGate.resolve()
    await Promise.all([w1, r2, r3])
    expect(events).toEqual(['r1:start', 'r1:end', 'w1:start', 'w1:end', 'r2:start', 'r3:start'])
  })

  it('연속 쓰기는 서로 겹치지 않고 순서대로 실행된다', async () => {
    const lock = new RWLock()
    const g1 = deferred()
    const order: string[] = []
    let concurrent = 0

    const w1 = lock.write(async () => {
      concurrent++
      expect(concurrent).toBe(1)
      order.push('w1:start')
      await g1.promise
      order.push('w1:end')
      concurrent--
    })

    const w2 = lock.write(async () => {
      concurrent++
      expect(concurrent).toBe(1)
      order.push('w2:start')
      order.push('w2:end')
      concurrent--
    })

    await Promise.resolve()
    expect(order).toEqual(['w1:start'])
    g1.resolve()
    await Promise.all([w1, w2])
    expect(order).toEqual(['w1:start', 'w1:end', 'w2:start', 'w2:end'])
  })

  it('읽기·쓰기 콜백이 예외를 던져도 잠금을 해제한다', async () => {
    const lock = new RWLock()
    await expect(lock.read(async () => { throw new Error('read fail') })).rejects.toThrow('read fail')
    await expect(lock.write(async () => { throw new Error('write fail') })).rejects.toThrow('write fail')
    expect(await lock.read(async () => 'ok')).toBe('ok')
    expect(await lock.write(async () => 'written')).toBe('written')
  })
})

describe('Semaphore · mapLimit', () => {
  it('동시 실행 수를 제한하면서 입력 순서를 유지한다', async () => {
    let active = 0
    let maxActive = 0
    const results = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      return n * 10
    })
    expect(maxActive).toBeLessThanOrEqual(3)
    expect(maxActive).toBeGreaterThan(1)
    expect(results).toEqual([10, 20, 30, 40, 50, 60, 70])
  })

  it('Semaphore 는 예외 발생 시에도 슬롯을 반환한다', async () => {
    const sem = new Semaphore(1)
    await expect(sem.run(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await sem.run(async () => 42)).toBe(42)
  })
})
