import { test, expect } from '@playwright/test'
import * as zip from 'fflate'
import { createWorkspaceArchive } from '../src/storage/workspace-archive.js'

// 导出的图片按未压缩条目写入, 本地头大小由数据描述符补全。
// 这里构造同样的结构, 并让图片数据里出现本地头签名, 覆盖流式扫描截断的回归。
function buildArchive(
  entries: Array<{ name: string; data: Uint8Array; deflate?: boolean }>,
) {
  const parts: Uint8Array[] = []
  let failure: Error | undefined
  const writer = new zip.Zip((error, data) => {
    if (error) failure = error
    else parts.push(data)
  })
  for (const entry of entries) {
    const target = entry.deflate
      ? new zip.ZipDeflate(entry.name, { level: 6 })
      : new zip.ZipPassThrough(entry.name)
    writer.add(target)
    target.push(entry.data, false)
    target.push(new Uint8Array(), true)
  }
  writer.end()
  if (failure) throw failure
  return new Blob(parts, { type: 'application/zip' })
}

function createArchive(beforePut = (_blob: Blob) => {}) {
  const assets = new Map<string, Blob>()
  const storage = {
    isSource: (source: string) => source.startsWith('asset:'),
    dataUrl: async (source: string) => source,
    readBlob: async (source: string) => assets.get(source),
    putAsset: async (id: string, blob: Blob) => {
      beforePut(blob)
      const source = `asset:${id}`
      assets.set(source, blob)
      return source
    },
    deleteAssets: async (sources: string[]) => {
      for (const source of sources) assets.delete(`asset:${source}`)
    },
  }
  return {
    assets,
    archive: createWorkspaceArchive(
      zip,
      storage,
      async (payload: unknown) => new Blob([JSON.stringify(payload)]),
      async (file: Blob) => JSON.parse(await file.text()),
      { read: async () => new Blob([]) },
    ),
  }
}

function manifest(files: string[]) {
  return {
    version: 14,
    scope: 'workspace',
    images: files.map((file, index) => ({
      id: `image-${index}`,
      type: 'image',
      file,
      mimeType: 'image/png',
      createdAt: index + 1,
    })),
    imageHistory: [],
    imageTasks: [],
    conversations: [],
  }
}

test('未压缩条目数据含本地头签名时仍完整导入', async () => {
  const image = new Uint8Array(1200 * 1024)
  for (let i = 0; i < image.length; i++) image[i] = (i * 31 + 7) & 0xff
  // 一处跨读取分块边界, 一处落在数据中间。
  image.set([0x50, 0x4b, 0x03, 0x04], 512 * 1024 - 2)
  image.set([0x50, 0x4b, 0x03, 0x04], 700 * 1024)
  image.set([0x50, 0x4b, 0x01, 0x02], 900 * 1024)
  const file = new File(
    [
      buildArchive([
        { name: 'outputs/0.png', data: image },
        {
          name: 'manifest.json',
          data: new TextEncoder().encode(
            JSON.stringify(manifest(['outputs/0.png'])),
          ),
          deflate: true,
        },
      ]),
    ],
    'backup.zip',
    { type: 'application/zip' },
  )
  const { archive, assets } = createArchive()
  const result = await archive.importFile(file, () => {})
  const imported = result.payload.images[0]
  expect(imported.hasBlob).toBe(true)
  expect(imported.file).toBeUndefined()
  const blob = assets.get(imported.src)!
  expect(blob.size).toBe(image.length)
  expect(
    Buffer.compare(Buffer.from(await blob.arrayBuffer()), Buffer.from(image)),
  ).toBe(0)
})

test('重复文件与缺少清单都会拒绝导入', async () => {
  const data = new Uint8Array([1, 2, 3])
  const duplicate = new File(
    [
      buildArchive([
        { name: 'outputs/0.png', data },
        { name: 'outputs/0.png', data },
        {
          name: 'manifest.json',
          data: new TextEncoder().encode(
            JSON.stringify(manifest(['outputs/0.png'])),
          ),
          deflate: true,
        },
      ]),
    ],
    'duplicate.zip',
  )
  const first = createArchive()
  await expect(first.archive.importFile(duplicate, () => {})).rejects.toThrow(
    '压缩包包含重复文件',
  )

  const missing = new File(
    [buildArchive([{ name: 'outputs/0.png', data }])],
    'missing.zip',
  )
  const second = createArchive()
  await expect(second.archive.importFile(missing, () => {})).rejects.toThrow(
    '压缩包缺少 manifest.json',
  )
})

test('中央目录越过压缩包边界时拒绝导入且不写入素材', async () => {
  const valid = buildArchive([
    { name: 'manifest.json', data: zip.strToU8(JSON.stringify(manifest([]))) },
  ])
  const bytes = await valid.arrayBuffer()
  new DataView(bytes).setUint32(bytes.byteLength - 22 + 12, bytes.byteLength, true)
  const { archive, assets } = createArchive()
  await expect(
    archive.importFile(new File([bytes], 'damaged.zip'), () => {}),
  ).rejects.toThrow('压缩包目录与文件大小不一致')
  expect(assets.size).toBe(0)
})

test('暂存媒体失败时删除已写入的条目, 不写后续条目', async () => {
  const paths = ['outputs/0.png', 'outputs/1.png', 'outputs/2.png']
  const file = new File(
    [buildArchive([
      ...paths.map((name) => ({ name, data: new Uint8Array([1, 2, 3]) })),
      { name: 'manifest.json', data: zip.strToU8(JSON.stringify(manifest(paths))) },
    ])],
    'backup.zip',
  )
  let writes = 0
  const { archive, assets } = createArchive(() => {
    if (++writes === 2) throw new Error('本地缓存写入失败')
  })

  await expect(archive.importFile(file)).rejects.toThrow('本地缓存写入失败')
  expect(writes).toBe(2)
  expect(assets.size).toBe(0)
})
