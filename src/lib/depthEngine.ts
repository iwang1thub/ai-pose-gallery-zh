import type { DepthWorkerMessage, DepthWorkerRequest } from '@/types/depth'

// 模块级单例 Worker：切换路由再回来时复用已加载的模型，避免重复下载/初始化
type Listener = (message: DepthWorkerMessage) => void

let worker: Worker | null = null
const listeners = new Set<Listener>()

function ensureWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('../workers/depth.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<DepthWorkerMessage>) => {
      for (const listener of listeners) listener(event.data)
    }
    worker.onerror = (event) => {
      const message = event.message || '深度图 Worker 加载失败'
      for (const listener of listeners) listener({ type: 'error', message })
    }
  }
  return worker
}

export function subscribeDepthWorker(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function runDepth(id: number, image: Blob): void {
  const request: DepthWorkerRequest = { type: 'run', id, image }
  ensureWorker().postMessage(request)
}
