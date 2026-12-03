import { test, expect } from '@playwright/test'
import { runImageAgent } from '../src/api/image-agent.js'

function call(id: string, name: string, args: object) {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }
}

const settings = {
  chatBaseUrl: 'https://api.test/chat/completions',
  chatSendReasoning: true,
  imageAgentPreview: false,
}

test('同一轮多个生图调用并发执行, 工具结果按调用顺序返回', async () => {
  let active = 0
  let maxActive = 0
  const events: string[] = []
  const requests: any[] = []
  let lastSteps: any[] = []
  const result = await runImageAgent({
    settings,
    messages: [{ role: 'user', content: '画三只不同的猫' }],
    imageIds: [],
    signal: new AbortController().signal,
    fetch: async (_url: string, { body }: any) => {
      const request = JSON.parse(body)
      requests.push(request)
      if (!request.messages.some((item: any) => item.role === 'tool'))
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  call('g1', 'generate_image', {
                    prompt: '猫一',
                    reference_image_ids: [],
                  }),
                  call('g2', 'generate_image', {
                    prompt: '猫二',
                    reference_image_ids: [],
                  }),
                  call('g3', 'generate_image', {
                    prompt: '猫三',
                    reference_image_ids: [],
                  }),
                ],
              },
            },
          ],
        })
      return Response.json({
        choices: [{ message: { content: '三张都好了' } }],
      })
    },
    generate: async (prompt: string) => {
      active++
      maxActive = Math.max(maxActive, active)
      events.push('start:' + prompt)
      await new Promise((resolve) => setTimeout(resolve, 40))
      active--
      events.push('end:' + prompt)
      return { status: 'success', imageIds: ['img-' + prompt] }
    },
    preview: async () => 'data:image/png;base64,x',
    onRound: () => {},
    onSteps: (steps: any[]) => {
      lastSteps = steps
    },
  })
  expect(result.content).toBe('三张都好了')
  expect(maxActive).toBe(3)
  expect(events.slice(0, 3)).toEqual(['start:猫一', 'start:猫二', 'start:猫三'])
  const tools = requests[1].messages.filter(
    (item: any) => item.role === 'tool',
  )
  expect(tools.map((item: any) => item.tool_call_id)).toEqual([
    'g1',
    'g2',
    'g3',
  ])
  expect(tools.map((item: any) => JSON.parse(item.content).imageIds[0])).toEqual(
    ['img-猫一', 'img-猫二', 'img-猫三'],
  )
  expect(lastSteps.filter((step) => step.type === 'waiting')).toHaveLength(3)
  expect(lastSteps.filter((step) => step.type === 'image')).toHaveLength(3)
  expect(
    lastSteps
      .filter((step) => step.type === 'waiting')
      .every((step) => step.endedAt),
  ).toBe(true)
})

test('并发时单个任务失败不影响其它任务的结果', async () => {
  const requests: any[] = []
  let lastSteps: any[] = []
  const result = await runImageAgent({
    settings,
    messages: [{ role: 'user', content: '画两张' }],
    imageIds: [],
    signal: new AbortController().signal,
    fetch: async (_url: string, { body }: any) => {
      const request = JSON.parse(body)
      requests.push(request)
      if (!request.messages.some((item: any) => item.role === 'tool'))
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  call('g1', 'generate_image', {
                    prompt: '成功',
                    reference_image_ids: [],
                  }),
                  call('g2', 'generate_image', {
                    prompt: '失败',
                    reference_image_ids: [],
                  }),
                ],
              },
            },
          ],
        })
      return Response.json({ choices: [{ message: { content: '完成' } }] })
    },
    generate: async (prompt: string) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      if (prompt === '失败') throw new Error('上游错误')
      return { status: 'success', imageIds: ['img-ok'] }
    },
    preview: async () => 'data:image/png;base64,x',
    onRound: () => {},
    onSteps: (steps: any[]) => {
      lastSteps = steps
    },
  })
  expect(result.content).toBe('完成')
  const tools = requests[1].messages
    .filter((item: any) => item.role === 'tool')
    .map((item: any) => JSON.parse(item.content))
  expect(tools[0].imageIds).toEqual(['img-ok'])
  expect(tools[1].status).toBe('error')
  expect(tools[1].error).toContain('上游错误')
  expect(lastSteps.some((step) => step.type === 'image' && step.error)).toBe(
    true,
  )
})

test('重试调用在本轮生图完成后按顺序执行', async () => {
  const requests: any[] = []
  const events: string[] = []
  await runImageAgent({
    settings: {
      ...settings,
      imageAgentRetryErrors: true,
      imageAgentErrorRetryLimit: 2,
      imageAgentPreview: true,
      imageAgentRetryMismatch: true,
    },
    messages: [{ role: 'user', content: '先画再重试' }],
    imageIds: [],
    signal: new AbortController().signal,
    fetch: async (_url: string, { body }: any) => {
      const request = JSON.parse(body)
      requests.push(request)
      const tools = request.messages.filter(
        (item: any) => item.role === 'tool',
      )
      if (!tools.length)
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  call('g1', 'generate_image', {
                    prompt: '第一张',
                    reference_image_ids: [],
                  }),
                ],
              },
            },
          ],
        })
      if (tools.length === 1)
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  call('g2', 'generate_image', {
                    prompt: '第二张',
                    reference_image_ids: [],
                  }),
                  call('r1', 'retry_image', {
                    tool_call_id: 'g1',
                    prompt: '重画第一张',
                  }),
                ],
              },
            },
          ],
        })
      return Response.json({ choices: [{ message: { content: '完成' } }] })
    },
    generate: async (prompt: string) => {
      events.push(prompt)
      await new Promise((resolve) => setTimeout(resolve, 20))
      return { status: 'success', imageIds: ['img-' + prompt] }
    },
    preview: async () => 'data:image/png;base64,x',
    onRound: () => {},
  })
  expect(events).toEqual(['第一张', '第二张', '重画第一张'])
})