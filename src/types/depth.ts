// 「深度图」工具页与 Web Worker 之间的消息协议
export type DepthDevice = 'webgpu' | 'wasm'
export type DepthHost = 'huggingface' | 'hf-mirror'

export interface DepthWorkerRequest {
  type: 'run'
  id: number
  image: Blob
}

export type DepthWorkerMessage =
  | {
      type: 'status'
      stage: 'loading' | 'ready' | 'running'
      device?: DepthDevice
      host?: DepthHost
      message?: string
    }
  | {
      type: 'progress'
      file?: string
      loaded: number
      total: number
      /** 0–100 */
      progress: number
    }
  | {
      type: 'result'
      id: number
      blob: Blob
      width: number
      height: number
    }
  | {
      type: 'error'
      id?: number
      message: string
    }
