import { common } from '@kit.AbilityKit'
import { LengthMetricsUnit } from '@kit.ArkUI'
import { fileIo as fs } from '@kit.CoreFileKit'
import { image } from '@kit.ImageKit'
import { media } from '@kit.MediaKit'
import { photoAccessHelper } from '@kit.MediaLibraryKit'
import { util } from '@kit.ArkTS'
import { hilog } from '@kit.PerformanceAnalysisKit'
import type { HostActionResponse } from './HostBridge'

export interface ContactSheetRenderCell {
  timestampSec: number
  x: number
  y: number
  width: number
  height: number
  badgeText: string
  isPrimary: boolean
  fitMode: string
}

interface ProbeVideoRequest {
  sourceUri: string
  timestampsSec: number[]
  probeWidth: number
  probeHeight: number
}

interface RenderSheetRequest {
  sourceUri: string
  canvasWidth: number
  canvasHeight: number
  bgColor: string
  cellBgColor: string
  badgeBgColor: string
  badgeBorderDefault: string
  badgeBorderPrimary: string
  badgeTextColor: string
  quality: number
  cells: ContactSheetRenderCell[]
}

interface VideoMetaInfo {
  durationSec: number
  width: number
  height: number
}

interface ProbeFrameEntry {
  timestampSec: number
  width: number
  height: number
  id: string
  size: number
}

interface DrawableRect {
  width: number
  height: number
}

function parseMetaNumber(raw: string | undefined): number {
  if (!raw) {
    return 0
  }
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : 0
}

async function readVideoMetadata(sourceUri: string): Promise<VideoMetaInfo> {
  const file = await openSourceFile(sourceUri)
  let extractor: media.AVMetadataExtractor | undefined = undefined
  try {
    extractor = await media.createAVMetadataExtractor()
    extractor.fdSrc = { fd: file.fd, offset: 0, length: -1 }
    const metadata = await extractor.fetchMetadata()
    const durationMs = parseMetaNumber(metadata.duration)
    const width = parseMetaNumber(metadata.videoWidth)
    const height = parseMetaNumber(metadata.videoHeight)
    return {
      durationSec: durationMs > 0 ? durationMs / 1000 : 0,
      width,
      height
    }
  } catch {
    hilog.warn(0, 'BiliScript', 'AVMetadataExtractor failed, falling back to caller metadata')
    return { durationSec: 0, width: 0, height: 0 }
  } finally {
    if (extractor) {
      try {
        await extractor.release()
      } catch {
      }
    }
    await fs.close(file)
  }
}

async function openSourceFile(sourceUri: string): Promise<fs.File> {
  if (!sourceUri) {
    throw new Error('缺少视频路径')
  }
  return await fs.open(sourceUri, fs.OpenMode.READ_ONLY)
}

async function fetchPixelMap(
  generator: media.AVImageGenerator,
  timestampSec: number,
  targetWidth: number,
  targetHeight: number,
  exact: boolean
): Promise<image.PixelMap> {
  const timeUs = Math.max(0, Math.round(timestampSec * 1000000))
  const param: media.PixelMapParams = {
    width: Math.max(1, Math.round(targetWidth)),
    height: Math.max(1, Math.round(targetHeight))
  }
  const primary = exact
    ? media.AVImageQueryOptions.AV_IMAGE_QUERY_CLOSEST
    : media.AVImageQueryOptions.AV_IMAGE_QUERY_CLOSEST_SYNC
  try {
    return await generator.fetchFrameByTime(timeUs, primary, param)
  } catch {
    return await generator.fetchFrameByTime(timeUs, media.AVImageQueryOptions.AV_IMAGE_QUERY_CLOSEST_SYNC, param)
  }
}

async function writeTempBinary(cacheDir: string, prefix: string, suffix: string, bytes: ArrayBuffer): Promise<string> {
  const id = util.generateRandomUUID()
  const path = `${cacheDir}/${prefix}-${id}${suffix}`
  const output = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY | fs.OpenMode.TRUNC)
  try {
    try {
      const written = await fs.write(output.fd, bytes)
      if (written !== bytes.byteLength) {
        throw new Error('incomplete write')
      }
    } finally {
      await fs.close(output)
    }
    return id
  } catch (error) {
    try {
      await fs.unlink(path)
    } catch {
    }
    throw error as Error
  }
}

function drawRoundedRectPath(
  ctx: OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2)
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.arcTo(x + width, y, x + width, y + r, r)
  ctx.lineTo(x + width, y + height - r)
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r)
  ctx.lineTo(x + r, y + height)
  ctx.arcTo(x, y + height, x, y + height - r, r)
  ctx.lineTo(x, y + r)
  ctx.arcTo(x, y, x + r, y, r)
  ctx.closePath()
}

function drawFittedPixelMap(
  ctx: OffscreenCanvasRenderingContext2D,
  pixelMap: image.PixelMap,
  srcSize: DrawableRect,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  fitMode: string
): void {
  const safeSrcW = Math.max(1, srcSize.width)
  const safeSrcH = Math.max(1, srcSize.height)
  const srcRatio = safeSrcW / safeSrcH
  const dstRatio = dw / Math.max(1, dh)

  if (fitMode === 'contain') {
    let drawW = dw
    let drawH = dh
    if (srcRatio > dstRatio) {
      drawH = dw / srcRatio
    } else {
      drawW = dh * srcRatio
    }
    const offsetX = dx + (dw - drawW) / 2
    const offsetY = dy + (dh - drawH) / 2
    ctx.drawImage(pixelMap, offsetX, offsetY, drawW, drawH)
    return
  }

  let sx = 0
  let sy = 0
  let sw = safeSrcW
  let sh = safeSrcH
  if (srcRatio > dstRatio) {
    sw = safeSrcH * dstRatio
    sx = (safeSrcW - sw) / 2
  } else {
    sh = safeSrcW / dstRatio
    sy = (safeSrcH - sh) / 2
  }
  ctx.drawImage(pixelMap, sx, sy, sw, sh, dx, dy, dw, dh)
}

function drawBadgeCapsule(
  ctx: OffscreenCanvasRenderingContext2D,
  text: string,
  cell: ContactSheetRenderCell,
  req: RenderSheetRequest
): void {
  if (!text) {
    return
  }
  const fontSize = Math.max(11, Math.min(18, Math.round(cell.height * 0.085)))
  const padX = Math.max(6, Math.round(fontSize * 0.55))
  const padY = Math.max(3, Math.round(fontSize * 0.25))
  const margin = Math.max(4, Math.round(Math.min(cell.width, cell.height) * 0.035))

  ctx.font = `bold ${fontSize}px sans-serif`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  const measured = ctx.measureText(text).width
  const maxBadgeW = Math.max(24, cell.width - margin * 2)
  const badgeW = Math.min(maxBadgeW, Math.ceil(measured + padX * 2))
  const badgeH = Math.ceil(fontSize + padY * 2)
  const badgeX = cell.x + margin
  const badgeY = cell.y + margin

  drawRoundedRectPath(ctx, badgeX, badgeY, badgeW, badgeH, badgeH / 2)
  ctx.fillStyle = req.badgeBgColor
  ctx.fill()
  ctx.lineWidth = cell.isPrimary ? 1.5 : 1
  ctx.strokeStyle = cell.isPrimary ? req.badgeBorderPrimary : req.badgeBorderDefault
  ctx.stroke()

  ctx.fillStyle = req.badgeTextColor
  ctx.fillText(text, badgeX + padX, badgeY + badgeH / 2 + 0.5, Math.max(10, badgeW - padX * 2))
}

export async function pickVideoForContactSheet(): Promise<HostActionResponse> {
  const options = new photoAccessHelper.PhotoSelectOptions()
  options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.VIDEO_TYPE
  options.maxSelectNumber = 1
  const result = await new photoAccessHelper.PhotoViewPicker().select(options)
  if (!result.photoUris || result.photoUris.length === 0) {
    return { ok: true, cancelled: true }
  }
  const uri = result.photoUris[0]
  if (!uri) {
    return { ok: true, cancelled: true }
  }
  const meta = await readVideoMetadata(uri)
  return {
    ok: true,
    content: JSON.stringify({
      sourceUri: uri,
      durationSec: meta.durationSec,
      width: meta.width,
      height: meta.height
    })
  }
}

export async function probeVideoFrames(
  context: common.UIAbilityContext,
  rawJson: string
): Promise<HostActionResponse> {
  const req = JSON.parse(rawJson) as ProbeVideoRequest
  const probeW = Math.max(9, Math.round(req.probeWidth || 36))
  const probeH = Math.max(8, Math.round(req.probeHeight || 32))
  if (!req.sourceUri || !req.timestampsSec || req.timestampsSec.length === 0) {
    return { ok: false, error: '抽帧参数无效' }
  }

  const meta = await readVideoMetadata(req.sourceUri)
  const file = await openSourceFile(req.sourceUri)
  let generator: media.AVImageGenerator | undefined = undefined
  try {
    generator = await media.createAVImageGenerator()
    generator.fdSrc = { fd: file.fd, offset: 0, length: -1 }

    // 经 OffscreenCanvas.getImageData 读取标准 RGBA，屏蔽不同解码器输出 BGRA/NV12/YUV 的差异。
    const probeCanvas = new OffscreenCanvas(probeW, probeH, LengthMetricsUnit.PX)
    const probeCtx = probeCanvas.getContext('2d', new RenderingContextSettings(true))
    const probes: ProbeFrameEntry[] = []
    let succeeded = false

    try {
      for (let i = 0; i < req.timestampsSec.length; i++) {
        const ts = req.timestampsSec[i]
        const pixelMap = await fetchPixelMap(generator, ts, probeW * 2, probeH * 2, false)
        try {
          probeCtx.clearRect(0, 0, probeW, probeH)
          probeCtx.drawImage(pixelMap, 0, 0, probeW, probeH)
          const imageData = probeCtx.getImageData(0, 0, probeW, probeH)
          const rgba = new Uint8Array(imageData.data)
          const id = await writeTempBinary(context.cacheDir, 'cs-probe', '.rgba', rgba.buffer.slice(rgba.byteOffset, rgba.byteOffset + rgba.byteLength))
          probes.push({
            timestampSec: ts,
            width: probeW,
            height: probeH,
            id,
            size: rgba.byteLength
          })
        } finally {
          try {
            await pixelMap.release()
          } catch {
          }
        }
      }
      succeeded = true
      return {
        ok: true,
        content: JSON.stringify({
          durationSec: meta.durationSec,
          width: meta.width,
          height: meta.height,
          probes
        })
      }
    } finally {
      if (!succeeded) {
        for (const probe of probes) {
          try {
            await fs.unlink(`${context.cacheDir}/cs-probe-${probe.id}.rgba`)
          } catch {
          }
        }
      }
    }
  } catch (error) {
    hilog.warn(0, 'BiliScript', 'probeVideoFrames failed: %{public}s', (error as Error).message)
    return { ok: false, error: '视频抽帧失败，请确认视频格式可解码后重试。' }
  } finally {
    if (generator) {
      try {
        await generator.release()
      } catch {
      }
    }
    await fs.close(file)
  }
}

export async function renderContactSheetNative(
  context: common.UIAbilityContext,
  rawJson: string
): Promise<HostActionResponse> {
  const req = JSON.parse(rawJson) as RenderSheetRequest
  if (!req.sourceUri || !req.cells || req.cells.length === 0 || req.canvasWidth <= 0 || req.canvasHeight <= 0) {
    return { ok: false, error: '拼图渲染参数无效' }
  }

  const file = await openSourceFile(req.sourceUri)
  let generator: media.AVImageGenerator | undefined = undefined
  let sheetPixelMap: image.PixelMap | undefined = undefined
  const packer = image.createImagePacker()
  try {
    generator = await media.createAVImageGenerator()
    generator.fdSrc = { fd: file.fd, offset: 0, length: -1 }

    const canvas = new OffscreenCanvas(req.canvasWidth, req.canvasHeight, LengthMetricsUnit.PX)
    const ctx = canvas.getContext('2d', new RenderingContextSettings(true))
    ctx.fillStyle = req.bgColor
    ctx.fillRect(0, 0, req.canvasWidth, req.canvasHeight)

    for (let i = 0; i < req.cells.length; i++) {
      const cell = req.cells[i]
      const pixelMap = await fetchPixelMap(generator, cell.timestampSec, cell.width, cell.height, true)
      try {
        const info = await pixelMap.getImageInfo()
        ctx.save()
        ctx.beginPath()
        ctx.rect(cell.x, cell.y, cell.width, cell.height)
        ctx.clip()
        ctx.fillStyle = req.cellBgColor
        ctx.fillRect(cell.x, cell.y, cell.width, cell.height)
        drawFittedPixelMap(ctx, pixelMap, { width: info.size.width, height: info.size.height },
          cell.x, cell.y, cell.width, cell.height, cell.fitMode)
        ctx.restore()
        drawBadgeCapsule(ctx, cell.badgeText, cell, req)
      } finally {
        try {
          await pixelMap.release()
        } catch {
        }
      }
    }

    sheetPixelMap = ctx.getPixelMap(0, 0, req.canvasWidth, req.canvasHeight)
    const quality = Math.max(1, Math.min(100, Math.round(req.quality * 100)))
    const packed = await packer.packToData(sheetPixelMap, { format: 'image/jpeg', quality })
    const id = await writeTempBinary(context.cacheDir, 'cs-out', '.jpg', packed)
    return {
      ok: true,
      content: JSON.stringify({
        id,
        size: packed.byteLength,
        mime: 'image/jpeg',
        width: req.canvasWidth,
        height: req.canvasHeight
      })
    }
  } catch (error) {
    hilog.warn(0, 'BiliScript', 'renderContactSheet failed: %{public}s', (error as Error).message)
    return { ok: false, error: '拼图合成失败，请稍后重试。' }
  } finally {
    try {
      await packer.release()
    } catch {
    }
    if (sheetPixelMap) {
      try {
        await sheetPixelMap.release()
      } catch {
      }
    }
    if (generator) {
      try {
        await generator.release()
      } catch {
      }
    }
    await fs.close(file)
  }
}
