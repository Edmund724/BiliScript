import { common } from '@kit.AbilityKit'
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit'
import { photoAccessHelper } from '@kit.MediaLibraryKit'
import { image } from '@kit.ImageKit'
import { util } from '@kit.ArkTS'
import { hilog } from '@kit.PerformanceAnalysisKit'

interface PickResult {
  ok: boolean
  cancelled?: boolean
  error?: string
  content?: string
}

async function selectUri(context: common.UIAbilityContext, photo: boolean): Promise<string | undefined> {
  if (photo) {
    const options = new photoAccessHelper.PhotoSelectOptions()
    options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_TYPE
    options.maxSelectNumber = 1
    const result = await new photoAccessHelper.PhotoViewPicker().select(options)
    return result.photoUris[0]
  }
  const options = new picker.DocumentSelectOptions()
  options.maxSelectNumber = 1
  const uris = await new picker.DocumentViewPicker(context).select(options)
  return uris[0]
}

async function compressPhoto(fd: number, maxBytes: number, maxEdge: number): Promise<ArrayBuffer> {
  const source = image.createImageSource(fd)
  try {
    const size = (await source.getImageInfo()).size
    const scale = Math.min(1, maxEdge / Math.max(size.width, size.height))
    const pixels = await source.createPixelMap({
      desiredSize: { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
    })
    try {
      const packer = image.createImagePacker()
      try {
        const data = await packer.packToData(pixels, { format: 'image/jpeg', quality: 86 })
        if (data.byteLength <= maxBytes) return data
        return await packer.packToData(pixels, { format: 'image/jpeg', quality: 64 })
      } finally {
        await packer.release()
      }
    } finally {
      await pixels.release()
    }
  } finally {
    await source.release()
  }
}

async function readSelection(uri: string, photo: boolean, maxBytes: number, maxEdge: number): Promise<ArrayBuffer | null> {
  const file = await fs.open(uri, fs.OpenMode.READ_ONLY)
  try {
    if (photo) return await compressPhoto(file.fd, maxBytes, maxEdge)
    const size = (await fs.stat(file.fd)).size
    if (size > maxBytes) return null
    if (size <= 0) throw new Error('empty file')
    const data = new ArrayBuffer(size)
    if (await fs.read(file.fd, data) !== size) throw new Error('incomplete file')
    return data
  } finally {
    await fs.close(file)
  }
}

export async function pickAttachment(context: common.UIAbilityContext, photo: boolean, maxBytes: number,
  maxEdge: number): Promise<PickResult> {
  if (!(maxBytes > 0 && maxEdge > 0)) return { ok: false, error: '无法读取附件限制，请重新打开对话。' }
  const uri = await selectUri(context, photo)
  if (!uri) {
    hilog.info(0, 'BiliScript', 'Attachment cancelled %{public}s', photo ? 'image' : 'text')
    return { ok: true, cancelled: true }
  }
  const data = await readSelection(uri, photo, maxBytes, maxEdge)
  if (!data || data.byteLength > maxBytes) {
    return { ok: false, error: `附件超过 ${maxBytes / 1024} KB 上限，请选择更小的文件。` }
  }
  const name = photo ? '图片.jpg' : new fileUri.FileUri(uri).name
  const id = util.generateRandomUUID()
  const path = `${context.cacheDir}/chat-${id}`
  const output = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
  try {
    try {
      if (await fs.write(output.fd, data) !== data.byteLength) throw new Error('incomplete write')
    } finally {
      await fs.close(output)
    }
    return { ok: true, content: JSON.stringify({ id, name, size: data.byteLength }) }
  } catch {
    await fs.unlink(path)
    return { ok: false, error: '附件暂存失败，请检查可用空间后重试。' }
  }
}
