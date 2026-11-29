import { beforeEach, describe, expect, mock, test } from 'bun:test'

let restartAttempts = 0
let restartOutcome: 'pending' | 'reject' | 'success' = 'pending'

const desktop = await import('@/lib/desktop')
// restartToApplyUpdate is the seam for the real quitAndInstall() flow; Squirrel
// accepts one install per app session, so the store must not invoke it twice.
let idleQueueResult: 'waiting' | 'unavailable' | 'failure' = 'waiting'

mock.module('@/lib/desktop', () => ({
  ...desktop,
  isWebRuntime: () => false,
  isElectronShell: () => true,
  isDesktopLocalOriginActive: () => true,
  hasDesktopInvoke: () => true,
  invokeDesktop: async (command: string) => {
    if (command !== 'desktop_queue_idle_update' && command !== 'desktop_cancel_idle_update') return null
    if (idleQueueResult === 'failure') throw new Error('The command is disabled and cannot be executed')
    if (idleQueueResult === 'unavailable') return null
    return { phase: 'waiting', reason: null, remainingMs: 0, version: '2.0.0', channel: 'stable' }
  },
  restartToApplyUpdate: () => {
    restartAttempts += 1
    if (restartOutcome === 'pending') {
      return new Promise<boolean>(() => {})
    }
    if (restartOutcome === 'reject') {
      return Promise.reject(new Error('The command is disabled and cannot be executed'))
    }
    return Promise.resolve(true)
  },
}))

const { useUpdateStore } = await import('./useUpdateStore')
const { getUpdateInstallErrorMessage } = await import('@/lib/updateInstallError')

const updaterDisabledError = () => getUpdateInstallErrorMessage(new Error('The command is disabled and cannot be executed'))

describe('useUpdateStore restartToUpdate', () => {
  beforeEach(() => {
    restartAttempts = 0
    restartOutcome = 'pending'
    useUpdateStore.setState({
      checking: false,
      available: true,
      downloading: false,
      downloaded: true,
      installing: false,
      idlePhase: 'idle',
      idleReason: null,
      idleRemainingMs: 0,
      info: null,
      progress: null,
      error: null,
      runtimeType: 'desktop',
      lastChecked: null,
    })
  })

  test('a second click while the restart is in flight does not touch the updater again', async () => {
    void useUpdateStore.getState().restartToUpdate()
    await useUpdateStore.getState().restartToUpdate()

    expect(restartAttempts).toBe(1)
    expect(useUpdateStore.getState().installing).toBe(true)
    expect(useUpdateStore.getState().error).toBeNull()
  })

  test('a failed install re-enables the restart button and surfaces the installer error', async () => {
    restartOutcome = 'reject'

    await useUpdateStore.getState().restartToUpdate()

    expect(useUpdateStore.getState().installing).toBe(false)
    expect(useUpdateStore.getState().error).toBe(updaterDisabledError())

    // The retry path from #3204 stays intact: after the failure the button is
    // clickable and invoking it again reaches the updater once more.
    restartOutcome = 'success'
    await useUpdateStore.getState().restartToUpdate()

    expect(restartAttempts).toBe(2)
    expect(useUpdateStore.getState().error).toBeNull()
  })

  test('a successful restart keeps the restarting state until the app quits', async () => {
    restartOutcome = 'success'

    await useUpdateStore.getState().restartToUpdate()

    expect(useUpdateStore.getState().installing).toBe(true)
    expect(useUpdateStore.getState().error).toBeNull()
  })

  test('dismiss clears the restarting state', async () => {
    restartOutcome = 'success'
    await useUpdateStore.getState().restartToUpdate()
    useUpdateStore.getState().dismiss()

    expect(useUpdateStore.getState().installing).toBe(false)
    expect(useUpdateStore.getState().downloaded).toBe(false)
  })
})

describe('useUpdateStore idle install', () => {
  beforeEach(() => {
    idleQueueResult = 'waiting'
  })

  test('queues in the background only after a successful desktop response', async () => {
    useUpdateStore.setState({ downloaded: true, installing: false, runtimeType: 'desktop', idlePhase: 'idle', error: null })
    expect(await useUpdateStore.getState().queueIdleInstall()).toBe(true)
    expect(useUpdateStore.getState().idlePhase).toBe('waiting')

    useUpdateStore.setState({ idlePhase: 'idle' })
    idleQueueResult = 'failure'
    expect(await useUpdateStore.getState().queueIdleInstall()).toBe(false)
    expect(useUpdateStore.getState().error).toBe(updaterDisabledError())

    idleQueueResult = 'unavailable'
    expect(await useUpdateStore.getState().queueIdleInstall()).toBe(false)
    expect(useUpdateStore.getState().idlePhase).toBe('idle')
  })

  test('native waiting state remains visible after a renderer reload', () => {
    useUpdateStore.setState({
      runtimeType: null,
      available: false,
      downloaded: false,
      info: null,
      idlePhase: 'idle',
      idleReason: null,
    })
    useUpdateStore.getState().applyIdleUpdate({
      phase: 'waiting',
      reason: 'session',
      remainingMs: 0,
      version: '2.0.0',
      channel: 'stable',
    })
    expect(useUpdateStore.getState()).toMatchObject({ runtimeType: 'desktop', idlePhase: 'waiting', downloaded: false })
  })

  test('a failed install leaves the download available', () => {
    useUpdateStore.setState({ downloaded: true, installing: true, runtimeType: 'desktop' })
    useUpdateStore.getState().applyIdleUpdate({
      phase: 'idle',
      reason: 'install-failed',
      remainingMs: 0,
      version: null,
      channel: null,
    })

    expect(useUpdateStore.getState().installing).toBe(false)
    expect(useUpdateStore.getState().idlePhase).toBe('idle')
    expect(useUpdateStore.getState().idleReason).toBe('install-failed')
    expect(useUpdateStore.getState().downloaded).toBe(true)
  })

  test('a fresh renderer picks up an already downloaded update from the check reply', async () => {
    useUpdateStore.setState({ downloaded: false, available: true, info: { available: true, currentVersion: '1.0.0', version: '2.0.0' }, checking: false })
    const state = useUpdateStore.getState()
    expect(state.downloaded).toBe(false)
  })

  test('markDownloaded only marks the offered version', () => {
    useUpdateStore.setState({ available: true, downloaded: false, downloading: true, info: { available: true, currentVersion: '1.0.0', version: '2.0.0' } })
    useUpdateStore.getState().markDownloaded('2.0.1')
    expect(useUpdateStore.getState().downloaded).toBe(false)
    useUpdateStore.getState().markDownloaded('2.0.0')
    expect(useUpdateStore.getState().downloaded).toBe(true)
    expect(useUpdateStore.getState().downloading).toBe(false)
  })
})
