import { env, pipeline, RawImage, type DepthEstimationPipeline } from '@huggingface/transformers'
import type { DepthDevice, DepthHost, DepthWorkerMessage, DepthWorkerRequest } from '@/types/depth'

// 浏览器端深度估计：Depth Anything V2 Small（ONNX 量化权重，按需从 HF / hf-mirror 拉取）
// - 模型权重不进仓库，走 CDN 远程加载；transformers.js 默认用 Cache API 缓存，二次打开不重复下载
// - WebGPU 可用时用 q4f16（约 19 MB），否则回退 WASM + q8（约 27 MB）
const MODEL_ID = 'onnx-community/depth-anything-v2-small'

const HOSTS: { host: DepthHost; url: string }[] = [
  { host: 'huggingface', url: 'https://huggingface.co/' },
  { host: 'hf-mirror', url: 'https://hf-mirror.com/' },
]

const workerScope = self as unknown as {
  postMessage: (message: DepthWorkerMessage) => void
  onmessage: ((event: MessageEvent<DepthWorkerRequest>) => void) | null
}

env.allowLocalModels = false
env.useBrowserCache = true
// 只保留 error 及以上级别的 ONNX Runtime 日志，避免控制台被「节点分配」警告刷屏
env.backends.onnx.logLevel = 'error'
env.backends.onnx.logSeverityLevel = 3

// transformers.js 的 pipeline() 返回类型是一个超大联合类型，直接调用会让 tsc 报 TS2590，这里收窄成本工具需要的形状
interface DepthPipelineOptions {
  device: string
  dtype: string
  session_options?: { logSeverityLevel?: number }
  progress_callback: (info: {
    status: string
    file?: string
    loaded?: number
    total?: number
    progress?: number
  }) => void
}

const createDepthPipeline = pipeline as unknown as (
  task: 'depth-estimation',
  model: string,
  options: DepthPipelineOptions
) => Promise<DepthEstimationPipeline>

let pipelinePromise: Promise<DepthEstimationPipeline> | null = null
let activeDevice: DepthDevice = 'wasm'
let activeHost: DepthHost = 'huggingface'

function post(message: DepthWorkerMessage): void {
  workerScope.postMessage(message)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

async function webgpuAvailable(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
    return Boolean(gpu) && Boolean(await gpu!.requestAdapter())
  } catch {
    return false
  }
}

async function build(device: DepthDevice, host: DepthHost): Promise<DepthEstimationPipeline> {
  env.remoteHost = HOSTS.find((item) => item.host === host)!.url
  activeDevice = device
  activeHost = host
  post({ type: 'status', stage: 'loading', device, host })
  return await createDepthPipeline('depth-estimation', MODEL_ID, {
    device,
    dtype: device === 'webgpu' ? 'q4f16' : 'q8',
    session_options: { logSeverityLevel: 3 },
    progress_callback: (info) => {
      if (info.status === 'progress') {
        post({
          type: 'progress',
          file: info.file,
          loaded: info.loaded ?? 0,
          total: info.total ?? 0,
          progress: info.progress ?? 0,
        })
      }
    },
  })
}

async function init(): Promise<DepthEstimationPipeline> {
  const gpu = await webgpuAvailable()
  const devices: DepthDevice[] = gpu ? ['webgpu', 'wasm'] : ['wasm']
  const failures: string[] = []

  for (const { host } of HOSTS) {
    for (const device of devices) {
      try {
        const pipe = await build(device, host)
        post({ type: 'status', stage: 'ready', device, host })
        return pipe
      } catch (error) {
        failures.push(`${host}/${device}: ${errorMessage(error)}`)
      }
    }
    if (host === 'huggingface') {
      post({
        type: 'status',
        stage: 'loading',
        host: 'hf-mirror',
        message: 'huggingface.co 加载失败，正在切换到 hf-mirror.com…',
      })
    }
  }

  throw new Error(`模型加载失败（已尝试 Hugging Face 与 hf-mirror）：${failures.join('；')}`)
}

function getPipeline(): Promise<DepthEstimationPipeline> {
  if (!pipelinePromise) {
    pipelinePromise = init()
    // 失败后允许下次上传重新尝试（网络恢复 / 切换镜像）
    pipelinePromise.catch(() => {
      pipelinePromise = null
    })
  }
  return pipelinePromise
}

async function run(id: number, blob: Blob): Promise<void> {
  try {
    const pipe = await getPipeline()
    post({ type: 'status', stage: 'running', device: activeDevice, host: activeHost })
    const image = await RawImage.fromBlob(blob)
    const output = await pipe(image)
    const result = Array.isArray(output) ? output[0] : output
    const depth = result.depth
    const depthBlob = await depth.toBlob('image/png')
    post({ type: 'result', id, blob: depthBlob, width: depth.width, height: depth.height })
  } catch (error) {
    post({ type: 'error', id, message: errorMessage(error) })
  }
}

workerScope.onmessage = (event: MessageEvent<DepthWorkerRequest>) => {
  const data = event.data
  if (data?.type === 'run') {
    void run(data.id, data.image)
  }
}
