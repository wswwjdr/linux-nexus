import { createHash } from 'node:crypto'
import { Client } from 'ssh2'
import { LocalizedError, msg } from '../../shared/i18n/messages'
import { endpointKey, passwordFor, profileFromState, readState } from '../state-store'
import {
  cancelClientTasks,
  executeRemoteCommand,
  executeSudoCommand,
  type RemoteCommandOptions,
  type RemoteCommandResult,
  type RemoteCommandTarget,
} from '../ssh-commands'
import type { TransferAuthContext } from './types'

export const DEFAULT_CHANNELS_PER_CONNECTION = 4
export const DEFAULT_MAX_CONNECTIONS_PER_POOL = 4
export const DEFAULT_IDLE_CONNECTION_TIMEOUT_MS = 60_000
const SSH_KEEPALIVE_INTERVAL_MS = 15_000
const SSH_KEEPALIVE_COUNT_MAX = 3
const CONNECT_TIMEOUT_MS = 15_000

export interface PooledTransportClient {
  execute(command: string, options?: RemoteCommandOptions): Promise<RemoteCommandResult>
  cancelAll(): Promise<void>
  close(): void
  onDisconnect(listener: () => void): () => void
}

export type TransportClientFactory = (
  auth: TransferAuthContext,
  signal: AbortSignal,
) => Promise<PooledTransportClient>

export interface TransportPoolConfig {
  channelsPerConnection?: number
  maxConnectionsPerPool?: number
  idleTimeoutMs?: number
  clientFactory?: TransportClientFactory
}

interface PooledConnection {
  id: number
  client: PooledTransportClient
  activeChannels: number
  maxChannels: number
  closed: boolean
  idleTimer?: NodeJS.Timeout
  unsubscribeDisconnect: () => void
}

interface Waiter {
  signal: AbortSignal
  resolve: (lease: TransportLease) => void
  reject: (error: unknown) => void
  onAbort: () => void
}

export interface TransportLease {
  target: RemoteCommandTarget
  release: () => void
}

/** Detects OpenSSH MaxSessions / channel-open rejections that warrant lowering per-connection channel count. */
export function isChannelLimitError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const text = error.message.toLowerCase()
  return text.includes('channel open failure')
    || text.includes('administratively prohibited')
    || text.includes('open failed')
    || text.includes('resource shortage')
}

function isAbortError(error: unknown): boolean {
  if (error instanceof Error) return error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR'
  return false
}

function createRealSshPooledClient(auth: TransferAuthContext, signal: AbortSignal): Promise<PooledTransportClient> {
  if (auth.fallbackTarget) {
    const target = auth.fallbackTarget
    return Promise.resolve({
      execute: (command, options) => executeRemoteCommand(target, command, options),
      cancelAll: () => Promise.resolve(),
      close: () => {},
      onDisconnect: () => () => {},
    })
  }

  const state = readState()
  const profile = profileFromState(state, auth.profileId)
  const password = passwordFor(state, auth.profileId)
  const expectedFingerprint = auth.hostFingerprint ?? state.hostKeys[endpointKey(profile)]
  if (!expectedFingerprint) {
    return Promise.reject(new LocalizedError(msg('connections.serverFingerprintHasNotBeenVerified')))
  }

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const client = new Client()
    const disconnectListeners = new Set<() => void>()
    let settled = false
    let closed = false

    const notifyDisconnect = () => {
      if (closed) return
      closed = true
      for (const listener of [...disconnectListeners]) listener()
      disconnectListeners.clear()
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      client.end()
      client.destroy()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })

    client.once('ready', () => {
      if (settled) {
        client.end()
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      const wrapped: PooledTransportClient = {
        execute: (command, options = {}) => auth.identity === 'sudo-root'
          ? executeSudoCommand(client, command, auth.sudoPassword, options)
          : executeRemoteCommand(client, command, options),
        cancelAll: () => cancelClientTasks(client),
        close: () => {
          notifyDisconnect()
          try { client.end() } catch { /* ignore */ }
        },
        onDisconnect: (listener) => {
          if (closed) {
            listener()
            return () => {}
          }
          disconnectListeners.add(listener)
          return () => { disconnectListeners.delete(listener) }
        },
      }
      resolve(wrapped)
    })

    client.on('error', (error: Error) => {
      if (!settled) {
        settled = true
        signal.removeEventListener('abort', onAbort)
        client.destroy()
        reject(error)
        return
      }
      notifyDisconnect()
      client.destroy()
    })

    client.on('close', () => {
      if (!settled) {
        settled = true
        signal.removeEventListener('abort', onAbort)
        reject(new LocalizedError(msg('errors.connectionClosedBeforeItWasEstablished')))
        return
      }
      notifyDisconnect()
    })

    client.on('end', () => {
      notifyDisconnect()
    })

    client.connect({
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password,
      readyTimeout: CONNECT_TIMEOUT_MS,
      keepaliveInterval: SSH_KEEPALIVE_INTERVAL_MS,
      keepaliveCountMax: SSH_KEEPALIVE_COUNT_MAX,
      hostVerifier: (hash: Buffer, callback: (verified: boolean) => void) => {
        const fingerprint = 'SHA256:' + createHash('sha256').update(hash).digest('base64').replace(/=+$/, '')
        callback(fingerprint === expectedFingerprint)
      },
    })
  })
}

class IdentityTransportPool {
  readonly connections: PooledConnection[] = []
  private readonly waiters: Waiter[] = []
  private readonly pendingConnects = new Set<AbortController>()
  private connectingCount = 0
  private effectiveMaxConnections: number
  private nextConnectionId = 1
  private disposed = false

  constructor(
    readonly key: string,
    readonly profileId: string,
    readonly sudoSessionId: string | undefined,
    private auth: TransferAuthContext,
    private readonly config: Required<TransportPoolConfig>,
  ) {
    this.effectiveMaxConnections = config.maxConnectionsPerPool
  }

  updateAuth(auth: TransferAuthContext): void {
    this.auth = auth
  }

  get activeConnectionCount(): number {
    return this.connections.filter((conn) => !conn.closed).length
  }

  get activeChannelCount(): number {
    return this.connections.reduce((sum, conn) => sum + (conn.closed ? 0 : conn.activeChannels), 0)
  }

  async acquire(signal: AbortSignal): Promise<TransportLease> {
    if (this.disposed) throw new DOMException('Aborted', 'AbortError')
    signal.throwIfAborted()

    const immediate = this.tryLeaseExisting()
    if (immediate) return immediate

    return new Promise<TransportLease>((resolve, reject) => {
      const waiter: Waiter = {
        signal,
        resolve,
        reject,
        onAbort: () => {
          const idx = this.waiters.indexOf(waiter)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(new DOMException('Aborted', 'AbortError'))
        },
      }
      signal.addEventListener('abort', waiter.onAbort, { once: true })
      this.waiters.push(waiter)
      this.ensureCapacity()
      // Re-check immediately in case a connection opened synchronously (e.g. mock transports).
      this.dispatchWaiters()
    })
  }

  private ensureCapacity(): void {
    if (this.disposed || this.waiters.length === 0) return
    const freeSlots = this.connections.reduce(
      (sum, conn) => sum + (conn.closed ? 0 : Math.max(0, conn.maxChannels - conn.activeChannels)),
      0,
    )
    const pendingCapacity = this.connectingCount * this.config.channelsPerConnection
    const shortfall = this.waiters.length - freeSlots - pendingCapacity
    if (shortfall <= 0) return
    const remainingBudget = this.effectiveMaxConnections - (this.connections.length + this.connectingCount)
    const toOpen = Math.max(0, Math.min(Math.ceil(shortfall / this.config.channelsPerConnection), remainingBudget))
    for (let i = 0; i < toOpen; i += 1) {
      void this.openConnection()
    }
  }

  private tryLeaseExisting(): TransportLease | null {
    let best: PooledConnection | null = null
    for (const conn of this.connections) {
      if (conn.closed || conn.activeChannels >= conn.maxChannels) continue
      if (!best || conn.activeChannels < best.activeChannels) best = conn
    }
    if (!best) return null
    return this.createLease(best)
  }

  private createLease(conn: PooledConnection): TransportLease {
    if (conn.idleTimer) {
      clearTimeout(conn.idleTimer)
      conn.idleTimer = undefined
    }
    conn.activeChannels += 1
    let released = false

    const release = () => {
      if (released) return
      released = true
      conn.activeChannels = Math.max(0, conn.activeChannels - 1)
      if (!conn.closed && conn.activeChannels === 0 && this.waiters.length === 0) {
        this.armIdleTimer(conn)
      }
      this.dispatchWaiters()
    }

    const target: RemoteCommandTarget = {
      execute: async (command, options) => {
        try {
          return await conn.client.execute(command, options)
        } catch (error) {
          if (!conn.closed && isChannelLimitError(error)) {
            // Lower this connection's channel cap to protect against strict server MaxSessions.
            conn.maxChannels = Math.max(1, conn.activeChannels - 1)
          }
          throw error
        }
      },
    }

    return { target, release }
  }

  private armIdleTimer(conn: PooledConnection): void {
    if (conn.idleTimer) clearTimeout(conn.idleTimer)
    if (this.config.idleTimeoutMs <= 0) {
      this.removeConnection(conn, true)
      return
    }
    conn.idleTimer = setTimeout(() => {
      conn.idleTimer = undefined
      if (!conn.closed && conn.activeChannels === 0 && this.waiters.length === 0) {
        this.removeConnection(conn, true)
      }
    }, this.config.idleTimeoutMs)
    conn.idleTimer.unref?.()
  }

  private removeConnection(conn: PooledConnection, closeClient: boolean): void {
    if (conn.closed) return
    conn.closed = true
    if (conn.idleTimer) {
      clearTimeout(conn.idleTimer)
      conn.idleTimer = undefined
    }
    conn.unsubscribeDisconnect()
    const idx = this.connections.indexOf(conn)
    if (idx >= 0) this.connections.splice(idx, 1)
    if (closeClient) conn.client.close()
    this.dispatchWaiters()
  }

  private async openConnection(): Promise<void> {
    if (this.disposed) return
    const controller = new AbortController()
    this.pendingConnects.add(controller)
    this.connectingCount += 1
    try {
      const client = await this.config.clientFactory(this.auth, controller.signal)
      if (this.disposed) {
        client.close()
        return
      }
      const conn: PooledConnection = {
        id: this.nextConnectionId++,
        client,
        activeChannels: 0,
        maxChannels: this.config.channelsPerConnection,
        closed: false,
        unsubscribeDisconnect: () => {},
      }
      conn.unsubscribeDisconnect = client.onDisconnect(() => {
        this.removeConnection(conn, false)
      })
      this.connections.push(conn)
      this.dispatchWaiters()
      if (!conn.closed && conn.activeChannels === 0 && this.waiters.length === 0) {
        this.armIdleTimer(conn)
      }
    } catch (error) {
      if (this.disposed || isAbortError(error)) return
      const healthyCount = this.connections.filter((c) => !c.closed).length
      if (healthyCount > 0) {
        // Server refused an extra connection (e.g. MaxStartups); cap pool to healthy connections and keep waiting smoothly.
        this.effectiveMaxConnections = Math.min(this.effectiveMaxConnections, healthyCount)
        this.dispatchWaiters()
      } else if (this.connectingCount <= 1) {
        // No healthy connection exists and no other connection attempt is in flight: fail pending waiters.
        const pending = this.waiters.splice(0, this.waiters.length)
        for (const waiter of pending) {
          waiter.signal.removeEventListener('abort', waiter.onAbort)
          waiter.reject(error)
        }
      }
    } finally {
      this.pendingConnects.delete(controller)
      this.connectingCount = Math.max(0, this.connectingCount - 1)
      this.ensureCapacity()
    }
  }

  private dispatchWaiters(): void {
    if (this.disposed) return
    while (this.waiters.length > 0) {
      const lease = this.tryLeaseExisting()
      if (!lease) {
        this.ensureCapacity()
        return
      }
      const waiter = this.waiters.shift()!
      waiter.signal.removeEventListener('abort', waiter.onAbort)
      if (waiter.signal.aborted) {
        lease.release()
        continue
      }
      waiter.resolve(lease)
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const controller of [...this.pendingConnects]) controller.abort()
    this.pendingConnects.clear()

    const pending = this.waiters.splice(0, this.waiters.length)
    for (const waiter of pending) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
      waiter.reject(new DOMException('Aborted', 'AbortError'))
    }

    const current = [...this.connections]
    this.connections.length = 0
    await Promise.allSettled(current.map(async (conn) => {
      conn.closed = true
      if (conn.idleTimer) {
        clearTimeout(conn.idleTimer)
        conn.idleTimer = undefined
      }
      conn.unsubscribeDisconnect()
      try {
        await conn.client.cancelAll()
      } finally {
        conn.client.close()
      }
    }))
  }
}

export class TransferTransportPoolManager {
  private readonly pools = new Map<string, IdentityTransportPool>()
  private config: Required<TransportPoolConfig>

  constructor(config: TransportPoolConfig = {}) {
    this.config = {
      channelsPerConnection: config.channelsPerConnection ?? DEFAULT_CHANNELS_PER_CONNECTION,
      maxConnectionsPerPool: config.maxConnectionsPerPool ?? DEFAULT_MAX_CONNECTIONS_PER_POOL,
      idleTimeoutMs: config.idleTimeoutMs ?? DEFAULT_IDLE_CONNECTION_TIMEOUT_MS,
      clientFactory: config.clientFactory ?? createRealSshPooledClient,
    }
  }

  configure(config: TransportPoolConfig): void {
    this.config = {
      channelsPerConnection: config.channelsPerConnection ?? this.config.channelsPerConnection,
      maxConnectionsPerPool: config.maxConnectionsPerPool ?? this.config.maxConnectionsPerPool,
      idleTimeoutMs: config.idleTimeoutMs ?? this.config.idleTimeoutMs,
      clientFactory: config.clientFactory ?? this.config.clientFactory,
    }
  }

  private poolKey(auth: TransferAuthContext): string {
    return auth.identity === 'sudo-root'
      ? `${auth.profileId}:sudo:${auth.sessionId}`
      : `${auth.profileId}:login`
  }

  private getOrCreatePool(auth: TransferAuthContext): IdentityTransportPool {
    const key = this.poolKey(auth)
    let pool = this.pools.get(key)
    if (!pool) {
      pool = new IdentityTransportPool(
        key,
        auth.profileId,
        auth.identity === 'sudo-root' ? auth.sessionId : undefined,
        auth,
        this.config,
      )
      this.pools.set(key, pool)
    } else {
      pool.updateAuth(auth)
    }
    return pool
  }

  /** Acquires a channel lease from the server's transfer SSH pool. */
  async acquire(auth: TransferAuthContext, signal: AbortSignal): Promise<TransportLease> {
    const pool = this.getOrCreatePool(auth)
    return pool.acquire(signal)
  }

  /**
   * Executes a transfer operation with automatic channel-limit failover across pooled connections.
   * Note: retries only when SSH refuses to open a channel before any payload runs.
   */
  async withTransport<T>(
    auth: TransferAuthContext,
    signal: AbortSignal,
    fn: (target: RemoteCommandTarget) => Promise<T>,
  ): Promise<T> {
    let attempt = 0
    for (;;) {
      signal.throwIfAborted()
      const lease = await this.acquire(auth, signal)
      try {
        return await fn(lease.target)
      } catch (error) {
        if (!signal.aborted && isChannelLimitError(error) && attempt < 2) {
          attempt += 1
          continue
        }
        throw error
      } finally {
        lease.release()
      }
    }
  }

  getStats(profileId: string): { connections: number; activeChannels: number } {
    let connections = 0
    let activeChannels = 0
    for (const pool of this.pools.values()) {
      if (pool.profileId !== profileId) continue
      connections += pool.activeConnectionCount
      activeChannels += pool.activeChannelCount
    }
    return { connections, activeChannels }
  }

  async disposeForSudoSession(profileId: string, sessionId: string): Promise<void> {
    const key = `${profileId}:sudo:${sessionId}`
    const pool = this.pools.get(key)
    if (!pool) return
    this.pools.delete(key)
    await pool.dispose()
  }

  async disposeForProfile(profileId: string): Promise<void> {
    const matching: IdentityTransportPool[] = []
    for (const [key, pool] of this.pools) {
      if (pool.profileId !== profileId) continue
      this.pools.delete(key)
      matching.push(pool)
    }
    await Promise.allSettled(matching.map((pool) => pool.dispose()))
  }

  async disposeAll(): Promise<void> {
    const all = [...this.pools.values()]
    this.pools.clear()
    await Promise.allSettled(all.map((pool) => pool.dispose()))
  }
}

export const transferTransportPool = new TransferTransportPoolManager()
