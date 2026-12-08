import type { Context } from '@deepseek-ai/cordis'
import type { ChangeRequestRef, ForgeReadiness, ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'

import { RepositoryReads } from './repository-reads.js'

export const name = 'dungsil-forge-read-cache'

export const inject = ['forge'] as const

/** cordis 추적 프록시가 원본 서비스 인스턴스를 내주는 키. */
const ORIGINAL = Symbol.for('cordis.original')

/** 이 플러그인이 감싸는 두 읽기만 담는다. 나머지 forge 서비스 API는 손대지 않는다. */
interface ReadService {
  readiness: (repository: ForgeRepository, signal: AbortSignal) => Promise<ForgeReadiness>
  findByHead: (repository: ForgeRepository, branch: string, signal: AbortSignal) => Promise<readonly ChangeRequestRef[]>
}

type ReadMethod = keyof ReadService

/**
 * 추적 프록시를 벗긴 공유 인스턴스를 돌려준다. 프록시에 쓰면 이 플러그인 컨텍스트에 묶인 그림자 메서드가
 * 공유 인스턴스에 남으므로 원본에 직접 설치해야 한다.
 */
const unwrap = (service: unknown): ReadService =>
  ((service as Record<symbol, unknown> | null)?.[ORIGINAL] ?? service) as ReadService

/**
 * 공유 인스턴스의 메서드 하나를 래퍼로 바꾸고, 되돌리는 함수를 돌려준다. 되돌릴 때는 그 자리에 아직 이
 * 래퍼가 있을 때만 원래 own 프로퍼티를 복원하거나, 없었다면 지워 프로토타입 메서드를 다시 드러낸다.
 */
const install = <Method extends ReadMethod>(
  target: ReadService,
  method: Method,
  wrapper: ReadService[Method]
): (() => void) => {
  const previous = Object.getOwnPropertyDescriptor(target, method)
  Object.defineProperty(target, method, { configurable: true, enumerable: false, value: wrapper, writable: true })
  return () => {
    if (Object.getOwnPropertyDescriptor(target, method)?.value !== wrapper) {
      // 다른 플러그인이 그 위에 감쌌다. 그 래퍼를 덮어쓰지 않는다.
      return
    }
    if (previous === undefined) {
      Reflect.deleteProperty(target, method)
    } else {
      Object.defineProperty(target, method, previous)
    }
  }
}

/**
 * 세션마다 반복되는 로그인 확인과 브랜치 조회를 서비스 경계에서 합친다.
 *
 * 두 읽기는 세션이 아니라 호스트 또는 저장소와 브랜치에만 달려 있으므로 같은 답을 공유해도 된다.
 * 패널이 `ctx.forge`로 부르는 경로를 감싸면 공급자 등록 순서와 무관하게 모든 소비자가 함께 읽는다.
 * 상태·체크·상세는 각자의 폴링과 이벤트가 최신성을 책임지므로 캐시에 넣지 않는다.
 */
export function apply(ctx: Context): void {
  // `ctx.forge`의 추적 프록시가 아니라 공유 인스턴스를 감싸야 다른 소비자의 호출에도 적용된다.
  const forge = unwrap(ctx.reflect.get('forge', false))
  const originalReadiness = forge.readiness
  const originalFindByHead = forge.findByHead
  const lifetime = new AbortController()
  const reads = new RepositoryReads(lifetime.signal)

  const restoreReadiness = install(forge, 'readiness', (repository, signal) =>
    reads.readiness(
      repository.forge,
      repository.host,
      async (inner) => await Reflect.apply(originalReadiness, forge, [repository, inner]),
      signal
    )
  )
  const restoreFindByHead = install(forge, 'findByHead', (repository, branch, signal) =>
    reads.findByHead(
      repository.forge,
      repository,
      branch,
      async (inner) => await Reflect.apply(originalFindByHead, forge, [repository, branch, inner]),
      signal
    )
  )

  // 공급자가 바뀌면 그 계열의 답만 달라진다. 먼저 등록된 소비자가 이벤트 안에서 다시 읽기 전에 비워야
  // 옛 답을 받거나 방금 시작한 읽기가 취소되지 않으므로 맨 앞에 건다.
  ctx.on('forge/providers-changed', (family: string) => reads.clearFamily(family), { prepend: true })
  ctx.effect(() => () => {
    restoreFindByHead()
    restoreReadiness()
    lifetime.abort()
  })
}
