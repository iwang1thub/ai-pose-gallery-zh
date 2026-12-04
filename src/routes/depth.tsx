import { createFileRoute, Link } from '@tanstack/react-router'
import {
  AlertTriangleIcon,
  CpuIcon,
  DownloadIcon,
  ImageUpIcon,
  Loader2Icon,
  RotateCcwIcon,
  ScanEyeIcon,
  SparklesIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PageHeader } from '@/components/common/PageHeader'
import { Section } from '@/components/common/FormSection'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { runDepth, subscribeDepthWorker } from '@/lib/depthEngine'
import { cn } from '@/lib/utils'
import { t } from '@/i18n'
import type { DepthDevice, DepthHost, DepthWorkerMessage } from '@/types/depth'

export const Route = createFileRoute('/depth')({
  staticData: { title: '深度图' },
  component: DepthPage,
})

// 深度估计模型内部会缩放到 518px，输入再大也只是浪费带宽和内存
const MAX_SIDE = 518

type Phase = 'idle' | 'preparing' | 'loading' | 'running' | 'done' | 'error'

interface DownloadProgress {
  file?: string
  loaded: number
  total: number
  percent: number
}

function formatMB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function prepareImage(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale))
  const height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error(t('浏览器不支持 Canvas，无法处理图片'))
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error(t('图片处理失败，请换一张图片试试'))
  return blob
}

function DepthPage() {
  const [phase, setPhase] = useState<Phase>('idle')
  const [sourceUrl, setSourceUrl] = useState<string | null>(null)
  const [depthUrl, setDepthUrl] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [sourceSize, setSourceSize] = useState<{ width: number; height: number } | null>(null)
  const [depthSize, setDepthSize] = useState<{ width: number; height: number } | null>(null)
  const [device, setDevice] = useState<DepthDevice | null>(null)
  const [host, setHost] = useState<DepthHost | null>(null)
  const [progress, setProgress] = useState<DownloadProgress | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)

  const inputRef = useRef<HTMLInputElement>(null)
  const runIdRef = useRef(0)
  const busyRef = useRef(false)
  const sourceUrlRef = useRef<string | null>(null)
  const depthUrlRef = useRef<string | null>(null)

  const replaceSourceUrl = useCallback((url: string | null) => {
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current)
    sourceUrlRef.current = url
    setSourceUrl(url)
  }, [])

  const replaceDepthUrl = useCallback((url: string | null) => {
    if (depthUrlRef.current) URL.revokeObjectURL(depthUrlRef.current)
    depthUrlRef.current = url
    setDepthUrl(url)
  }, [])

  const handleFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith('image/')) {
        setError(t('请上传图片文件（PNG / JPEG / WebP 等）'))
        setPhase('error')
        return
      }
      if (busyRef.current) return
      busyRef.current = true
      setError(null)
      setNotice(null)
      setProgress(null)
      setDepthSize(null)
      replaceDepthUrl(null)
      replaceSourceUrl(URL.createObjectURL(file))
      setFileName(file.name || t('粘贴的图片'))
      setPhase('preparing')

      try {
        const prepared = await prepareImage(file)
        const bitmap = await createImageBitmap(prepared)
        setSourceSize({ width: bitmap.width, height: bitmap.height })
        bitmap.close()
        setPhase('loading')
        runDepth(++runIdRef.current, prepared)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
        setPhase('error')
        busyRef.current = false
      }
    },
    [replaceDepthUrl, replaceSourceUrl]
  )

  useEffect(() => {
    const unsubscribe = subscribeDepthWorker((message: DepthWorkerMessage) => {
      if (message.type === 'status') {
        if (message.device) setDevice(message.device)
        if (message.host) setHost(message.host)
        if (message.stage === 'loading') {
          setPhase('loading')
          setNotice(message.message ?? null)
        } else if (message.stage === 'ready') {
          setNotice(null)
        } else if (message.stage === 'running') {
          setNotice(null)
          setPhase('running')
        }
      } else if (message.type === 'progress') {
        setProgress({
          file: message.file,
          loaded: message.loaded,
          total: message.total,
          percent: Math.max(0, Math.min(100, message.progress)),
        })
      } else if (message.type === 'result') {
        if (message.id !== runIdRef.current) return
        replaceDepthUrl(URL.createObjectURL(message.blob))
        setDepthSize({ width: message.width, height: message.height })
        setProgress(null)
        setPhase('done')
        busyRef.current = false
      } else if (message.type === 'error') {
        if (message.id !== undefined && message.id !== runIdRef.current) return
        setError(message.message)
        setProgress(null)
        setPhase('error')
        busyRef.current = false
      }
    })
    return unsubscribe
  }, [replaceDepthUrl])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const item = Array.from(event.clipboardData?.items ?? []).find((entry) => entry.type.startsWith('image/'))
      const file = item?.getAsFile()
      if (file) {
        event.preventDefault()
        void handleFile(file)
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [handleFile])

  useEffect(
    () => () => {
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current)
      if (depthUrlRef.current) URL.revokeObjectURL(depthUrlRef.current)
    },
    []
  )

  const busy = phase === 'preparing' || phase === 'loading' || phase === 'running'
  const deviceLabel = device === 'webgpu' ? 'WebGPU · q4f16' : device === 'wasm' ? 'WASM · q8' : t('自动选择')

  const reset = () => {
    runIdRef.current += 1
    busyRef.current = false
    replaceSourceUrl(null)
    replaceDepthUrl(null)
    setSourceSize(null)
    setDepthSize(null)
    setFileName('')
    setProgress(null)
    setNotice(null)
    setError(null)
    setPhase('idle')
  }

  return (
    <>
      <PageHeader
        title={t('深度图')}
        description={t('浏览器本地运行 Depth Anything V2 Small，一键把人像 / 任意图片转成深度图，图片不会上传服务器。')}
        actions={
          <>
            <Badge variant="secondary">
              <CpuIcon />
              {deviceLabel}
            </Badge>
            <Button variant="outline" size="sm" asChild>
              <Link to="/poses">{t('动作姿势库')}</Link>
            </Button>
            <Button size="sm" asChild>
              <Link to="/studio">
                <SparklesIcon />
                {t('AI 合成台')}
              </Link>
            </Button>
          </>
        }
      />

      <Section
        title={t('上传图片')}
        desc={t('点击选择、拖拽到虚线框，或直接 Ctrl / Cmd + V 粘贴；长边超过 518px 会自动缩小。')}
        className="@lg/section:grid-cols-1"
        actions={
          sourceUrl && (
            <Button variant="outline" size="sm" onClick={reset} disabled={busy}>
              <RotateCcwIcon />
              {t('重新开始')}
            </Button>
          )
        }
      >
        <div
          role="button"
          tabIndex={0}
          onClick={() => !busy && inputRef.current?.click()}
          onKeyDown={(event) => {
            if ((event.key === 'Enter' || event.key === ' ') && !busy) {
              event.preventDefault()
              inputRef.current?.click()
            }
          }}
          onDragOver={(event) => {
            event.preventDefault()
            if (!busy) setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            const file = event.dataTransfer.files?.[0]
            if (file) void handleFile(file)
          }}
          className={cn(
            'flex min-h-44 cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border bg-background p-6 text-center transition-colors',
            dragging && 'border-primary bg-primary/5',
            busy && 'cursor-default opacity-80'
          )}
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              if (file) void handleFile(file)
              event.target.value = ''
            }}
          />
          {sourceUrl ? (
            <img
              src={sourceUrl}
              alt={t('原图预览')}
              className="max-h-56 max-w-full rounded-xl object-contain shadow-sm"
            />
          ) : (
            <div className="flex size-12 items-center justify-center rounded-full bg-muted">
              <ImageUpIcon className="size-6 text-muted-foreground" />
            </div>
          )}
          <div className="space-y-1">
            <p className="text-sm font-medium">
              {sourceUrl ? fileName : t('点击选择图片，或拖拽到这里')}
            </p>
            <p className="text-xs text-muted-foreground">
              {sourceSize
                ? t('输入 {w} × {h} px · 仅在本机浏览器内处理', { w: sourceSize.width, h: sourceSize.height })
                : t('支持 PNG / JPEG / WebP；也可以直接粘贴剪贴板里的图片')}
            </p>
          </div>
        </div>

        {phase === 'preparing' && (
          <div className="flex items-center gap-2 rounded-xl bg-background px-4 py-3 text-sm text-muted-foreground">
            <Loader2Icon className="size-4 animate-spin" />
            {t('正在读取并压缩图片…')}
          </div>
        )}

        {(phase === 'loading' || phase === 'running') && (
          <div className="space-y-2 rounded-xl bg-background px-4 py-3">
            <div className="flex items-center gap-2 text-sm">
              <Loader2Icon className="size-4 animate-spin text-primary" />
              <span className="font-medium">
                {phase === 'loading' ? t('正在加载深度模型…') : t('正在推理，生成深度图…')}
              </span>
              {host && (
                <span className="text-xs text-muted-foreground">
                  {host === 'hf-mirror' ? 'hf-mirror.com' : 'huggingface.co'}
                </span>
              )}
            </div>
            {progress && phase === 'loading' && (
              <>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-200"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {t('下载模型 {percent}%', { percent: progress.percent.toFixed(0) })}
                  {progress.file ? ` · ${progress.file}` : ''}
                  {progress.total > 0 ? ` · ${formatMB(progress.loaded)} / ${formatMB(progress.total)}` : ''}
                </p>
              </>
            )}
            {phase === 'loading' && !progress && (
              <p className="text-xs text-muted-foreground">
                {t('首次使用需要下载约 20–30 MB 的量化模型，之后会走浏览器缓存，不再重复下载。')}
              </p>
            )}
            {notice && <p className="text-xs text-amber-600 dark:text-amber-400">{notice}</p>}
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 space-y-1">
              <p className="font-medium">{t('生成失败')}</p>
              <p className="text-xs break-words">{error}</p>
              <p className="text-xs text-destructive/80">
                {t('若国内网络访问 huggingface.co 失败，工具会自动回退 hf-mirror.com；仍失败请检查网络或稍后重试。')}
              </p>
            </div>
          </div>
        )}
      </Section>

      {(sourceUrl || depthUrl) && (
        <Section
          title={t('原图 / 深度图对比')}
          desc={t('白色越亮表示越靠近镜头。深度图可直接下载 PNG，用于 ControlNet 或角色合成参考。')}
          className="@lg/section:grid-cols-2"
        >
          <figure className="flex flex-col gap-2 rounded-2xl bg-background p-3">
            <figcaption className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('原图')}</span>
              {sourceSize && (
                <span>
                  {sourceSize.width} × {sourceSize.height}
                </span>
              )}
            </figcaption>
            <div className="flex min-h-56 items-center justify-center overflow-hidden rounded-xl bg-muted/40">
              {sourceUrl ? (
                <img src={sourceUrl} alt={t('原图')} className="max-h-[420px] w-full object-contain" />
              ) : (
                <span className="text-xs text-muted-foreground">{t('尚未上传图片')}</span>
              )}
            </div>
          </figure>

          <figure className="flex flex-col gap-2 rounded-2xl bg-background p-3">
            <figcaption className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{t('深度图')}</span>
              {depthSize && (
                <span>
                  {depthSize.width} × {depthSize.height}
                </span>
              )}
            </figcaption>
            <div className="flex min-h-56 items-center justify-center overflow-hidden rounded-xl bg-muted/40">
              {depthUrl ? (
                <img src={depthUrl} alt={t('深度图')} className="max-h-[420px] w-full object-contain" />
              ) : (
                <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
                  {busy ? <Loader2Icon className="size-5 animate-spin" /> : <ScanEyeIcon className="size-5" />}
                  {busy ? t('生成中…') : t('等待生成')}
                </div>
              )}
            </div>
            {depthUrl && (
              <Button size="sm" asChild>
                <a
                  href={depthUrl}
                  download={`${fileName.replace(/\.[^.]+$/, '') || 'depth'}-depth.png`}
                >
                  <DownloadIcon />
                  {t('下载深度图 PNG')}
                </a>
              </Button>
            )}
          </figure>
        </Section>
      )}

      <Section title={t('使用提示')} className="@lg/section:grid-cols-3">
        <div className="rounded-2xl bg-background p-4 text-xs leading-relaxed text-muted-foreground">
          <h3 className="text-sm font-semibold text-foreground">{t('纯浏览器推理')}</h3>
          <p className="mt-1">
            {t('模型在本机 Web Worker 内运行，图片不会上传到任何服务器；关闭页面即结束。')}
          </p>
        </div>
        <div className="rounded-2xl bg-background p-4 text-xs leading-relaxed text-muted-foreground">
          <h3 className="text-sm font-semibold text-foreground">{t('WebGPU 优先')}</h3>
          <p className="mt-1">
            {t('浏览器支持 WebGPU 时速度更快；不支持会自动回退 WASM，速度稍慢但结果一致。')}
          </p>
        </div>
        <div className="rounded-2xl bg-background p-4 text-xs leading-relaxed text-muted-foreground">
          <h3 className="text-sm font-semibold text-foreground">{t('拿去创作')}</h3>
          <p className="mt-1">
            {t('下载的深度图可作为 ControlNet Depth 参考，配合姿势库或 AI 合成台生成角色立绘。')}
          </p>
        </div>
      </Section>
    </>
  )
}
