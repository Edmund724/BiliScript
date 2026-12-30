import { common, Want } from '@kit.AbilityKit'
import { uniformTypeDescriptor as utd } from '@kit.ArkData'
import { BusinessError, deviceInfo, pasteboard } from '@kit.BasicServicesKit'
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { systemShare } from '@kit.ShareKit'
import { scanBarcode, scanCore } from '@kit.ScanKit'
import { createReceiver, openCredentialEnvelope } from './CredentialEnvelope'
import { pickAttachment } from './AttachmentPicker'
import { pickVideoForContactSheet, probeVideoFrames, renderContactSheetNative } from './ContactSheetBridge'
import { dictationAction } from './DictationRecorder'
import { speechAction } from './SpeechPlayer'

interface HostActionRequest {
  action: string
  maxBytes?: number
  maxEdge?: number
  code?: string
  text?: string
  title?: string
  path?: string
  fileName?: string
  mime?: string
  url?: string
}

export interface HostActionResponse {
  ok: boolean
  content?: string
  cancelled?: boolean
  error?: string
}

function resolveFileUtd(fileName: string, mime: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png') || mime === 'image/png') {
    return utd.UniformDataType.PNG
  }
  const dot = lower.lastIndexOf('.')
  if (dot >= 0) {
    const ext = lower.substring(dot)
    const detected = utd.getUniformDataTypeByFilenameExtension(ext)
    if (detected) {
      return detected
    }
  }
  if (mime.startsWith('text/')) {
    return utd.UniformDataType.PLAIN_TEXT
  }
  return utd.UniformDataType.FILE
}

async function copyText(text: string): Promise<HostActionResponse> {
  const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text)
  await pasteboard.getSystemPasteboard().setData(data)
  return { ok: true }
}

async function showSystemShare(
  context: common.UIAbilityContext,
  data: systemShare.SharedData,
  previewMode: systemShare.SharePreviewMode
): Promise<HostActionResponse> {
  const controller = new systemShare.ShareController(data)
  let onDismiss: () => void = (): void => {}
  const dismissed = new Promise<void>((resolve) => {
    onDismiss = (): void => resolve()
  })
  let completed = false
  const onCompleted = (): void => {
    completed = true
  }
  try {
    controller.on('dismiss', onDismiss)
    if (deviceInfo.sdkApiVersion >= 18) {
      controller.on('shareCompleted', onCompleted)
    }
    await controller.show(context, {
      selectionMode: systemShare.SelectionMode.SINGLE,
      previewMode
    })
    hilog.info(0, 'BiliScript', 'Share panel shown')
    await dismissed
    // API 17 只能获知面板已关闭。
    return { ok: true, cancelled: deviceInfo.sdkApiVersion >= 18 && !completed }
  } catch (error) {
    return { ok: false, error: `系统分享不可用 (${(error as BusinessError).code})` }
  } finally {
    try {
      controller.off('dismiss', onDismiss)
      if (deviceInfo.sdkApiVersion >= 18) {
        controller.off('shareCompleted', onCompleted)
      }
    } catch {
      hilog.warn(0, 'BiliScript', '解除系统分享监听失败')
    }
  }
}

async function shareText(context: common.UIAbilityContext, text: string, title: string): Promise<HostActionResponse> {
  const data = new systemShare.SharedData({
    utd: utd.UniformDataType.PLAIN_TEXT,
    content: text,
    title: title || 'BiliScript 字幕'
  })
  return await showSystemShare(context, data, systemShare.SharePreviewMode.DEFAULT)
}

async function shareFile(
  context: common.UIAbilityContext,
  path: string,
  fileName: string,
  mime: string,
  title: string
): Promise<HostActionResponse> {
  const uri = fileUri.getUriFromPath(path)
  const recordUtd = resolveFileUtd(fileName, mime)
  const data = new systemShare.SharedData({
    utd: recordUtd,
    uri,
    title: title || fileName
  })
  const preview = recordUtd === utd.UniformDataType.PNG
    ? systemShare.SharePreviewMode.DETAIL
    : systemShare.SharePreviewMode.DEFAULT
  return await showSystemShare(context, data, preview)
}

async function saveFile(
  context: common.UIAbilityContext,
  sourcePath: string,
  fileName: string
): Promise<HostActionResponse> {
  const options = new picker.DocumentSaveOptions()
  options.newFileNames = [fileName]
  const documentPicker = new picker.DocumentViewPicker(context)
  const targets = await documentPicker.save(options)
  if (!targets || targets.length === 0) {
    return { ok: true, cancelled: true }
  }
  const destUri = targets[0]
  const srcFile = fs.openSync(sourcePath, fs.OpenMode.READ_ONLY)
  const destFile = fs.openSync(destUri, fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC)
  try {
    const stat = fs.statSync(sourcePath)
    const buffer = new ArrayBuffer(Math.max(stat.size, 1))
    if (stat.size > 0) {
      const readLen = fs.readSync(srcFile.fd, buffer)
      if (readLen > 0) {
        fs.writeSync(destFile.fd, buffer, { length: readLen })
      }
    }
  } finally {
    fs.closeSync(srcFile)
    fs.closeSync(destFile)
  }
  return { ok: true, cancelled: false }
}

async function openHttpsUrl(context: common.UIAbilityContext, url: string): Promise<HostActionResponse> {
  if (!url.startsWith('https://')) {
    return { ok: false, error: '仅支持打开 HTTPS 链接' }
  }
  await context.startAbility({
    action: 'ohos.want.action.viewData',
    entities: ['entity.system.browsable'],
    uri: url
  })
  return { ok: true }
}

export async function handleHostAction(
  context: common.UIAbilityContext,
  rawJson: string
): Promise<string> {
  try {
    const request = JSON.parse(rawJson) as HostActionRequest
    let response: HostActionResponse
    switch (request.action) {
      case 'pickImage':
      case 'pickText':
        response = await pickAttachment(context, request.action === 'pickImage', Number(request.maxBytes), Number(request.maxEdge))
        break
      case 'pickVideo':
        response = await pickVideoForContactSheet()
        break
      case 'probeVideoFrames':
        response = await probeVideoFrames(context, rawJson)
        break
      case 'renderContactSheet':
        response = await renderContactSheetNative(context, rawJson)
        break
      case 'speech':
        response = await speechAction(context, rawJson)
        break
      case 'dictation':
        response = await dictationAction(context, rawJson)
        break
      case 'createReceiver':
        response = { ok: true, content: await createReceiver() }
        break
      case 'scanTransfer':
        try {
          const scan = await scanBarcode.startScanForResult(context, {
            scanTypes: [scanCore.ScanType.QR_CODE], enableMultiMode: false, enableAlbum: false
          })
          response = { ok: true, content: scan.originalValue }
        } catch (error) {
          response = { ok: false, cancelled: (error as BusinessError).code === 1000500002 }
        }
        break
      case 'openTransfer':
        response = { ok: true, content: await openCredentialEnvelope(request.code ?? '', request.text ?? '') }
        break
      case 'copyText':
        response = await copyText(request.text ?? '')
        break
      case 'shareText':
        response = await shareText(context, request.text ?? '', request.title ?? '')
        break
      case 'shareFile':
        response = await shareFile(
          context,
          request.path ?? '',
          request.fileName ?? 'export.txt',
          request.mime ?? 'text/plain',
          request.title ?? ''
        )
        break
      case 'saveFile':
        response = await saveFile(context, request.path ?? '', request.fileName ?? 'export.txt')
        break
      case 'openUrl':
        response = await openHttpsUrl(context, request.url ?? '')
        break
      default:
        response = { ok: false, error: `未知宿主操作 ${request.action}` }
        break
    }
    return JSON.stringify(response)
  } catch (error) {
    hilog.warn(0, 'BiliScript', 'Host action failed')
    return JSON.stringify({ ok: false, error: '宿主操作执行失败' } as HostActionResponse)
  }
}

export async function extractIncomingShareText(want: Want): Promise<string | null> {
  const direct = want.parameters?.['sharedText']
  if (typeof direct === 'string' && direct.trim().length > 0) {
    return direct
  }
  try {
    const shared = await systemShare.getSharedData(want)
    const records = shared.getRecords()
    const chunks: string[] = []
    for (const record of records) {
      if (record.content && record.content.trim().length > 0) {
        chunks.push(record.content.trim())
      }
      if (record.title && record.title.trim().length > 0) {
        chunks.push(record.title.trim())
      }
      if (record.description && record.description.trim().length > 0) {
        chunks.push(record.description.trim())
      }
      if (record.uri && record.uri.trim().length > 0 && !record.uri.startsWith('file://')) {
        chunks.push(record.uri.trim())
      }
    }
    if (chunks.length > 0) {
      return chunks.join(' ')
    }
  } catch {
    // 非系统分享 Want 时忽略解析异常
  }
  const paramText = want.parameters?.['text']
  if (typeof paramText === 'string' && paramText.trim().length > 0) {
    return paramText
  }
  if (typeof want.uri === 'string' && want.uri.trim().length > 0) {
    return want.uri.trim()
  }
  if (want.action === 'ohos.want.action.sendData') {
    return ''
  }
  return null
}
