// 导出按资源的实际产出来源分类, 与当前对话的引用标签无关。
export function outputImageIds(payload) {
  const ids = new Set(
    (payload.images || [])
      .filter((image) => image.origin === 'generated' || image.batchId)
      .map((image) => image.id),
  )
  for (const batch of payload.imageHistory || [])
    for (const id of batch.imageIds || []) ids.add(id)
  for (const conversation of payload.conversations || [])
    for (const message of conversation.messages || [])
      if (message.role === 'assistant')
        for (const id of message.imageIds || []) ids.add(id)
  return ids
}

// 导入按中央目录记录的偏移和长度读取。导出走流式写入, 本地头里的
// 大小是 0 并由数据描述符补全, fflate 的流式 Unzip 只能扫描下一个
// PK\x03\x04 来切分未压缩条目; 图片数据里出现该字节序列时会提前截断,
// 随后被当成新的本地头, 最终报 invalid zip data。
const ZIP_END = 0x06054b50
const ZIP_END64 = 0x06064b50
const ZIP_LOCATOR64 = 0x07064b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_LOCAL = 0x04034b50

function zipU16(bytes, at) {
  return bytes[at] | (bytes[at + 1] << 8)
}

function zipU32(bytes, at) {
  return (
    (bytes[at] |
      (bytes[at + 1] << 8) |
      (bytes[at + 2] << 16) |
      (bytes[at + 3] << 24)) >>>
    0
  )
}

function zipU64(bytes, at) {
  return zipU32(bytes, at) + zipU32(bytes, at + 4) * 0x100000000
}

function checkZipRange(start, length, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) ||
      start < 0 || length < 0 || start > end || length > end - start)
    throw new Error('压缩包目录与文件大小不一致')
}

async function zipReadRange(file, start, length) {
  checkZipRange(start, length, file.size)
  return new Uint8Array(await file.slice(start, start + length).arrayBuffer())
}

// 从末尾定位中央目录, 兼容 ZIP64。
async function zipReadDirectory(file) {
  if (file.size < 22) throw new Error('压缩包内容不完整')
  const tail = Math.min(file.size, 22 + 0xffff)
  const start = file.size - tail
  const bytes = new Uint8Array(await file.slice(start).arrayBuffer())
  for (let at = bytes.length - 22; at >= 0; at--) {
    if (zipU32(bytes, at) !== ZIP_END) continue
    // 注释长度必须正好补齐到文件末尾, 避免命中注释里的伪签名。
    if (at + 22 + zipU16(bytes, at + 20) !== bytes.length) continue
    let count = zipU16(bytes, at + 10)
    let size = zipU32(bytes, at + 12)
    let offset = zipU32(bytes, at + 16)
    let directoryEnd = start + at
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
      const locator = at - 20
      if (locator >= 0 && zipU32(bytes, locator) === ZIP_LOCATOR64) {
        const record = zipU64(bytes, locator + 8)
        checkZipRange(record, 56, start + locator)
        const head = await zipReadRange(file, record, 56)
        if (zipU32(head, 0) === ZIP_END64) {
          count = zipU64(head, 32)
          size = zipU64(head, 40)
          offset = zipU64(head, 48)
          directoryEnd = record
        }
      }
    }
    if (!count) throw new Error('压缩包没有文件')
    checkZipRange(offset, size, directoryEnd)
    if (!Number.isSafeInteger(count) || count > Math.floor(size / 46))
      throw new Error('压缩包目录条目数不符')
    const directory = await zipReadRange(file, offset, size)
    const entries = []
    for (let at2 = 0; at2 + 46 <= directory.length;) {
      if (zipU32(directory, at2) !== ZIP_CENTRAL) break
      const method = zipU16(directory, at2 + 10)
      let compressed = zipU32(directory, at2 + 20)
      let original = zipU32(directory, at2 + 24)
      const nameLength = zipU16(directory, at2 + 28)
      const extraLength = zipU16(directory, at2 + 30)
      const commentLength = zipU16(directory, at2 + 32)
      checkZipRange(at2 + 46, nameLength + extraLength + commentLength, directory.length)
      let local = zipU32(directory, at2 + 42)
      const name = new TextDecoder().decode(
        directory.subarray(at2 + 46, at2 + 46 + nameLength),
      )
      const extra = directory.subarray(
        at2 + 46 + nameLength,
        at2 + 46 + nameLength + extraLength,
      )
      for (let field = 0; field + 4 <= extra.length;) {
        const id = zipU16(extra, field)
        const length = zipU16(extra, field + 2)
        if (id === 0x0001) {
          let value = field + 4
          const end = Math.min(extra.length, field + 4 + length)
          if (original === 0xffffffff && value + 8 <= end) {
            original = zipU64(extra, value)
            value += 8
          }
          if (compressed === 0xffffffff && value + 8 <= end) {
            compressed = zipU64(extra, value)
            value += 8
          }
          if (local === 0xffffffff && value + 8 <= end)
            local = zipU64(extra, value)
        }
        field += 4 + length
      }
      checkZipRange(local, 30, offset)
      checkZipRange(local + 30, compressed, offset)
      if (!Number.isSafeInteger(original)) throw new Error('压缩包文件大小不正确')
      entries.push({ name, method, compressed, original, local, directoryOffset: offset })
      at2 += 46 + nameLength + extraLength + commentLength
    }
    if (entries.length !== count) throw new Error('压缩包目录条目数不符')
    return entries
  }
  throw new Error('压缩包格式不正确')
}

async function zipReadEntry(zip, file, entry, pause, type = '') {
  const header = await zipReadRange(file, entry.local, 30)
  if (zipU32(header, 0) !== ZIP_LOCAL) throw new Error('压缩包目录与文件不一致')
  const start = entry.local + 30 + zipU16(header, 26) + zipU16(header, 28)
  checkZipRange(start, entry.compressed, entry.directoryOffset)
  if (entry.method === 0) {
    if (entry.compressed !== entry.original)
      throw new Error(`压缩包文件大小不符: ${entry.name}`)
  } else if (entry.method !== 8) {
    throw new Error(`不支持的压缩方式 ${entry.method}`)
  }

  // 文件选择器返回的切片仍引用原 ZIP，部分浏览器无法将它直接写入 IndexedDB。
  // 分块读取实际字节，只在内存组装当前条目，且不转码原始媒体。
  const parts = []
  let decoder
  let failure
  if (entry.method === 8) {
    decoder = new zip.UnzipInflate()
    decoder.ondata = (error, data) => {
      if (error) failure = error
      else if (data.length) parts.push(new Blob([data]))
    }
  }
  const step = 512 * 1024
  for (let read = 0; read < entry.compressed; read += step) {
    const length = Math.min(step, entry.compressed - read)
    const data = await zipReadRange(file, start + read, length)
    if (decoder) decoder.push(data, read + length >= entry.compressed)
    else parts.push(new Blob([data]))
    if (failure) throw failure
    if (decoder) await pause()
  }
  if (decoder && !entry.compressed) decoder.push(new Uint8Array(), true)
  if (failure) throw failure
  const blob = new Blob(parts, { type })
  if (blob.size !== entry.original)
    throw new Error(`压缩包文件大小不符: ${entry.name}`)
  return blob
}

// 只读取清单、图片和 PDF, 其它条目跳过, 与导出结构一致。
async function zipArchiveEntries(file) {
  const entries = await zipReadDirectory(file)
  const targets = new Map()
  for (const entry of entries) {
    if (
      entry.name !== 'manifest.json' &&
      !/^(?:images|inputs|outputs)\/\d+(?:\.[a-z0-9]+)?$/i.test(entry.name) &&
      !/^files\/\d+\.(?:pdf|txt)$/i.test(entry.name)
    )
      continue
    if (targets.has(entry.name)) throw new Error('压缩包包含重复文件')
    targets.set(entry.name, entry)
  }
  if (!targets.has('manifest.json')) throw new Error('压缩包缺少 manifest.json')
  return targets
}

// 两个入口共用 ZIP 格式, 图片逐个读写, 不在内存构造整库 Base64。
export function createWorkspaceArchive(
  zip,
  storage,
  createJson,
  readJson,
  documents,
) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 0))
  function snapshot(value) {
    if (Array.isArray(value)) return value.map(snapshot)
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, snapshot(item)]),
      )
    return value
  }
  async function exportFile(payload, onProgress = (_progress) => {}) {
    payload = snapshot(payload)
    const parts = []
    let failure
    const writer = new zip.Zip((error, data) => {
      if (error) failure = error
      else parts.push(new Blob([data]))
    })
    const images = []
    const originals = payload.images || []
    const attachments = (payload.conversations || []).flatMap((conversation) =>
      conversation.messages.flatMap((message) => message.files || []),
    )
    const uniqueFiles = [
      ...new Map(attachments.map((file) => [file.id, file])).values(),
    ]
    const outputs = outputImageIds(payload)
    const progressStep =
      0.9 / Math.max(1, originals.length + uniqueFiles.length)
    onProgress(0)
    await pause()
    for (let i = 0; i < originals.length; i++) {
      const image = {
        ...originals[i],
        origin: outputs.has(originals[i].id) ? 'generated' : 'upload',
      }
      const source =
        storage.isSource(image.src) && !image.hasBlob
          ? await storage.dataUrl(image.src)
          : image.src
      if (!storage.isSource(source) && !source?.startsWith('data:')) {
        images.push({ ...image, src: source })
        onProgress((i + 1) * progressStep)
        continue
      }
      const blob = await storage.readBlob(source)
      const extension =
        { 'image/svg+xml': 'svg', 'image/jpeg': 'jpg' }[blob.type] ||
        blob.type.split('/')[1]?.replace(/[^a-z0-9]/gi, '') ||
        'bin'
      const directory = outputs.has(image.id) ? 'outputs' : 'inputs'
      const file = `${directory}/${i}.${extension}`
      const entry = new zip.ZipPassThrough(file)
      writer.add(entry)
      for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
        entry.push(
          new Uint8Array(
            await blob.slice(offset, offset + 256 * 1024).arrayBuffer(),
          ),
          false,
        )
        if (failure) throw failure
        onProgress(
          i * progressStep +
            Math.min(1, (offset + 256 * 1024) / Math.max(1, blob.size)) *
              progressStep,
        )
        await pause()
      }
      entry.push(new Uint8Array(), true)
      const { src, ...metadata } = image
      images.push({ ...metadata, file, mimeType: blob.type })
      onProgress((i + 1) * progressStep)
    }
    for (const [index, file] of uniqueFiles.entries()) {
      const blob = await documents.read(file.id)
      const path = `files/${index}.${file.kind === 'text' ? 'txt' : 'pdf'}`
      const entry = new zip.ZipPassThrough(path)
      writer.add(entry)
      for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
        entry.push(
          new Uint8Array(
            await blob.slice(offset, offset + 256 * 1024).arrayBuffer(),
          ),
          false,
        )
        if (failure) throw failure
        onProgress(
          (originals.length +
            index +
            Math.min(1, (offset + 256 * 1024) / blob.size)) *
            progressStep,
        )
        await pause()
      }
      entry.push(new Uint8Array(), true)
      for (const reference of attachments)
        if (reference.id === file.id) reference.archiveFile = path
    }
    // 清单保存资源路径, 图片和 PDF 正文分别写入压缩包。
    const manifest = await createJson({ ...payload, version: 14, images })
    const entry = new zip.ZipDeflate('manifest.json', { level: 6 })
    writer.add(entry)
    for (let offset = 0; offset < manifest.size; offset += 128 * 1024) {
      entry.push(
        new Uint8Array(
          await manifest.slice(offset, offset + 128 * 1024).arrayBuffer(),
        ),
        false,
      )
      onProgress(
        Math.min(
          1,
          0.9 + (0.1 * (offset + 128 * 1024)) / Math.max(manifest.size, 1),
        ),
      )
      await pause()
    }
    entry.push(new Uint8Array(), true)
    writer.end()
    if (failure) throw failure
    onProgress(1)
    return new Blob(parts, { type: 'application/zip' })
  }

  async function importFile(file, onProgress = (_progress) => {}) {
    const signature = new Uint8Array(await file.slice(0, 4).arrayBuffer())
    if (signature[0] !== 80 || signature[1] !== 75)
      return {
        payload: await readJson(file, onProgress),
        dispose: async () => {},
      }
    const session = `import/${Date.now()}-${Math.random().toString(36).slice(2)}/`
    const staged = []
    const files = new Map()
    const dispose = () => storage.deleteAssets(staged)
    try {
      const entries = await zipArchiveEntries(file)
      const manifest = await zipReadEntry(
        zip,
        file,
        entries.get('manifest.json'),
        pause,
      )
      entries.delete('manifest.json')
      const payload = await readJson(new File([manifest], 'manifest.json'))
      const mimeByFile = new Map()
      for (const image of payload.images || [])
        if (image.file)
          mimeByFile.set(
            image.file,
            image.mimeType || 'application/octet-stream',
          )
      for (const conversation of payload.conversations || [])
        for (const message of conversation.messages || [])
          for (const file of message.files || [])
            if (file.archiveFile)
              mimeByFile.set(
                file.archiveFile,
                file.kind === 'text' || /\.txt$/i.test(file.archiveFile)
                  ? 'text/plain'
                  : 'application/pdf',
              )
      const totalBytes = [...entries.values()].reduce(
        (sum, entry) => sum + entry.compressed,
        0,
      )
      let writtenBytes = 0
      for (const [name, entry] of entries) {
        const type = mimeByFile.get(name) || 'application/octet-stream'
        const data = await zipReadEntry(zip, file, entry, pause, type)
        const id = session + name
        staged.push(id)
        files.set(name, await storage.putAsset(id, data))
        writtenBytes += entry.compressed
        onProgress((0.9 * writtenBytes) / Math.max(1, totalBytes))
        await pause()
      }
      for (const conversation of payload.conversations || [])
        for (const message of conversation.messages || [])
          for (const file of message.files || []) {
            if (!file.archiveFile) continue
            if (!files.get(file.archiveFile))
              throw new Error(`备份缺少附件文件: ${file.name}`)
            file.archiveSource = files.get(file.archiveFile)
            delete file.archiveFile
          }
      for (const image of payload.images || []) {
        if (!image.file) continue
        if (!files.get(image.file))
          throw new Error(`备份缺少图片文件: ${image.file}`)
        image.src = files.get(image.file)
        image.hasBlob = true
        delete image.file
        delete image.mimeType
      }
      onProgress(1)
      return { payload, dispose }
    } catch (error) {
      await dispose()
      throw error
    }
  }
  return { exportFile, importFile }
}
