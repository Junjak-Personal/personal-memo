/**
 * 저장소 동시성 제어 유틸리티.
 * - RWLock: 다수 읽기 동시 허용, 쓰기 배타 보장, FIFO 대기로 쓰기 기아 방지.
 * - Semaphore / mapLimit: 디렉터리 순회·파일 읽기 동시성 상한 제어.
 */

interface LockWaiter {
  kind: 'read' | 'write'
  grant: () => void
}

export class RWLock {
  private activeReaders = 0
  private writerActive = false
  private readonly waiters: LockWaiter[] = []

  async read<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireRead()
    try {
      return await fn()
    } finally {
      this.releaseRead()
    }
  }

  async write<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquireWrite()
    try {
      return await fn()
    } finally {
      this.releaseWrite()
    }
  }

  private acquireRead(): Promise<void> {
    if (!this.writerActive && this.waiters.length === 0) {
      this.activeReaders++
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      this.waiters.push({ kind: 'read', grant: resolve })
    })
  }

  private acquireWrite(): Promise<void> {
    if (!this.writerActive && this.activeReaders === 0 && this.waiters.length === 0) {
      this.writerActive = true
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      this.waiters.push({ kind: 'write', grant: resolve })
    })
  }

  private releaseRead() {
    this.activeReaders--
    if (this.activeReaders === 0) this.drain()
  }

  private releaseWrite() {
    this.writerActive = false
    this.drain()
  }

  private drain() {
    if (this.writerActive || this.waiters.length === 0) return
    const head = this.waiters[0]!
    if (head.kind === 'write') {
      if (this.activeReaders === 0) {
        this.waiters.shift()
        this.writerActive = true
        head.grant()
      }
      return
    }
    while (this.waiters.length > 0 && this.waiters[0]!.kind === 'read') {
      const next = this.waiters.shift()!
      this.activeReaders++
      next.grant()
    }
  }
}

export class Semaphore {
  private active = 0
  private readonly queue: Array<() => void> = []

  constructor(private readonly limit: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve))
    }
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) {
        const index = next++
        results[index] = await fn(items[index]!, index)
      }
    }),
  )
  return results
}
