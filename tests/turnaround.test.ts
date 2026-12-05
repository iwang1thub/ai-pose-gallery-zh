import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null },
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
})
after(() => server.close())

const { buildRecipePrompt, effectiveRecipe, generateCharacterImage } = await server.ssrLoadModule('/src/services/aiGenerator.ts')

const portraitRef = 'data:image/png;base64,UE9SVFJBSVQ='
const costumeRef = 'data:image/png;base64,Q09TVFVNRQ=='
const poseRef = 'data:image/png;base64,UE9TRQ=='

const recipe = {
  portrait: {
    id: 'portrait-1',
    source: 'upload' as const,
    分区: '上传',
    发长: '长发',
    发型名称: '标准基础款',
    标题: '长发・标准款',
    宽: 1024,
    高: 1280,
    字节数: 1,
    精选: false,
    热门: false,
    缩略图: portraitRef,
    原图: portraitRef,
    检索: '',
  },
  costume: {
    id: 'costume-1',
    source: 'upload' as const,
    分类: '上传',
    服装名称: '灰色运动套装',
    标签: [],
    关键词: '',
    缩略图: costumeRef,
    预览图: costumeRef,
    原图: costumeRef,
    检索: '',
  },
  pose: {
    id: 'pose-1',
    source: 'upload' as const,
    体系: '上传',
    姿势编号: '',
    分类: '上传',
    姿势名称: '站立',
    角度: '正面',
    缩略图: poseRef,
    原图: poseRef,
    检索: '',
  },
  extraImages: [],
}

const baseConfig = {
  activeProvider: 'doubao',
  imagePassMode: 'url',
  useProxy: false,
  stylePreset: 'realistic',
  outputMode: 'turnaround',
  sendStitchedSheet: false,
  providers: {
    doubao: { model: 'doubao-seedream-5-0', customModel: '', baseUrl: 'https://ark.cn-beijing.volces.com', apiKey: 'test-key' },
    gpt: { model: 'gpt-image-2.5', customModel: '', baseUrl: 'https://api.openai.com/v1', apiKey: 'test-key' },
  },
  doubaoParams: { size: '2K', sequentialImageGeneration: 'auto', watermark: false, responseFormat: 'b64_json' },
  gptParams: { endpointMode: 'images_edits_json', size: '1024x1536', quality: 'high', inputFidelity: 'high', background: 'auto', outputFormat: 'png', moderation: 'auto' },
}

async function captureRequest(config: Record<string, unknown>) {
  const originalFetch = globalThis.fetch
  const requests: Array<{ url: string; payload: any }> = []
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), payload: JSON.parse(String(init?.body)) })
    return Response.json({ data: [{ b64_json: 'AAAA' }] })
  }
  try {
    await generateCharacterImage({ recipe: recipe as any, prompt: 'prompt', config: config as any })
    assert.equal(requests.length, 1, 'must not retry a generation')
    return requests[0]
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('effectiveRecipe drops the pose slot in turnaround mode only', () => {
  assert.equal(effectiveRecipe(recipe as any, 'turnaround').pose, null)
  assert.equal(effectiveRecipe(recipe as any, 'single').pose, recipe.pose)
})

test('turnaround prompt contains the 6-panel layout and no pose clause', () => {
  const prompt = buildRecipePrompt(recipe as any, 'realistic', [], 'turnaround')
  assert.match(prompt, /角色三视图设定集/)
  assert.match(prompt, /3 列 × 2 行/)
  assert.match(prompt, /正面全身/)
  assert.match(prompt, /左侧面全身/)
  assert.match(prompt, /背面全身/)
  assert.match(prompt, /头部特写/)
  assert.doesNotMatch(prompt, /• 姿势：/)
})

test('single mode keeps the pose clause', () => {
  const prompt = buildRecipePrompt(recipe as any, 'realistic', [], 'single')
  assert.match(prompt, /• 姿势：/)
  assert.doesNotMatch(prompt, /角色三视图设定集/)
})

test('doubao turnaround forces a square size, disables sequential mode and drops the pose image', async () => {
  const { payload } = await captureRequest(baseConfig)
  assert.equal(payload.size, '2048x2048')
  assert.equal(payload.sequential_image_generation, 'disabled')
  assert.equal(payload.image.length, 2)
  assert.equal(payload.image.includes(recipe.pose.原图), false)
})

test('gpt turnaround forces a square size and drops the pose image', async () => {
  const config = {
    ...baseConfig,
    activeProvider: 'gpt',
    providers: {
      ...baseConfig.providers,
      gpt: { ...baseConfig.providers.gpt, model: 'gpt-image-2.5' },
    },
  }
  const { payload } = await captureRequest(config)
  assert.equal(payload.size, '1024x1024')
  assert.equal(payload.images.length, 2)
})
