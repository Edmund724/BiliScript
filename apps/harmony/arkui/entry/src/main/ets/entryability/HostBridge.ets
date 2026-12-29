import { common, Want } from '@kit.AbilityKit'
import { uniformTypeDescriptor as utd } from '@kit.ArkData'
import { BusinessError, pasteboard } from '@kit.BasicServicesKit'
import { fileIo as fs, fileUri, picker } from '@kit.CoreFileKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import { systemShare } from '@kit.ShareKit'

interface HostActionRequest {
  action: string
  text?: string
  title?: string
  path?: string
  fileName?: string
  mime?: string
  url?: string
}

interface HostActionResponse {
  ok: boolean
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
  return await new Promise<HostActionResponse>((resolve) => {
    let settled = false
    const onDismiss = (): void => {
      finish({ ok: true, cancelled: true })
    }
    const finish = (response: HostActionResponse): void => {
      if (settled) {
        return
      }
      settled = true
      try {
        controller.off('dismiss', onDismiss)
      } catch {
        // 忽略重复解绑
      }
      resolve(response)
    }
    try {
      controller.on('dismiss', onDismiss)
    } catch {
      // 某些系统版本可能不支持 dismiss 监听，交由 show 结束兜底
    }
    controller.show(context, {
      selectionMode: systemShare.SelectionMode.SINGLE,
      previewMode
    }).then(() => {
      // 面板已拉起；等待 dismiss 回调确保临时文件在分享结束后再清理。
    }).catch((err: BusinessError) => {
      finish({ ok: false, error: `系统分享不可用 (${err.code})` })
    })
  })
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
    const message = error instanceof Error ? error.message : '宿主操作执行失败'
    hilog.warn(0, 'BiliScript', 'Host action failed %{public}s', message)
    return JSON.stringify({ ok: false, error: message } as HostActionResponse)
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
