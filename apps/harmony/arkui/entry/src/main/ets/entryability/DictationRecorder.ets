import { abilityAccessCtrl, bundleManager, common } from '@kit.AbilityKit'
import { audio } from '@kit.AudioKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { hilog } from '@kit.PerformanceAnalysisKit'

import type { HostActionResponse } from './HostBridge'

interface DictationRequest {
  op: string
  id?: string
  maxSeconds?: number
}

interface DictationPollPayload {
  seconds: number
  level: number
  atLimit: boolean
  failed: boolean
  active: boolean
}

const SAMPLE_RATE = 16000
const BYTES_PER_SECOND = SAMPLE_RATE * 2

let activeSession: RecordingSession | undefined

function checkMicrophonePermissionSync(): boolean {
  try {
    const info = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION)
    const status = abilityAccessCtrl.createAtManager().checkAccessTokenSync(
      info.appInfo.accessTokenId,
      'ohos.permission.MICROPHONE'
    )
    return status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED
  } catch {
    return false
  }
}

async function requestMicrophonePermission(context: common.UIAbilityContext): Promise<boolean> {
  try {
    const result = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(
      context,
      ['ohos.permission.MICROPHONE']
    )
    return result.authResults.length > 0 && result.authResults[0] === 0
  } catch {
    return false
  }
}

class RecordingSession {
  readonly id: string
  private readonly maxBytes: number
  private readonly context: common.UIAbilityContext
  private capturer: audio.AudioCapturer | undefined
  private chunks: Uint8Array[] = []
  private totalBytes: number = 0
  private level: number = 0
  private atLimit: boolean = false
  private failed: boolean = false
  private stopped: boolean = false
  private released: boolean = false

  constructor(context: common.UIAbilityContext, id: string, maxSeconds: number) {
    this.context = context
    this.id = id
    this.maxBytes = Math.max(1, maxSeconds) * BYTES_PER_SECOND
  }

  private readonly onReadData = (buffer: ArrayBuffer): void => {
    if (this.stopped || this.failed || buffer.byteLength === 0) {
      return
    }
    const remaining = this.maxBytes - this.totalBytes
    if (remaining <= 0) {
      this.atLimit = true
      return
    }
    const take = Math.min(buffer.byteLength, remaining)
    const copy = new Uint8Array(take)
    copy.set(new Uint8Array(buffer, 0, take))
    this.chunks.push(copy)
    this.totalBytes += take
    const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
    let peak = 0
    for (let i = 0; i + 1 < copy.byteLength; i += 2) {
      const sample = Math.abs(view.getInt16(i, true))
      if (sample > peak) peak = sample
    }
    this.level = Math.sqrt(peak / 32768)
    if (this.totalBytes >= this.maxBytes) {
      this.atLimit = true
      this.stopped = true
      const current = this.capturer
      if (current) {
        current.stop().catch(() => {
          hilog.warn(0, 'BiliScript', '停止满时长录音失败')
        })
      }
    }
  }

  private readonly onStateChange = (state: audio.AudioState): void => {
    if (!this.stopped && (
      state === audio.AudioState.STATE_STOPPED ||
      state === audio.AudioState.STATE_RELEASED ||
      state === audio.AudioState.STATE_INVALID
    )) {
      this.failed = true
    }
  }

  async start(): Promise<void> {
    if (!checkMicrophonePermissionSync()) {
      throw new Error('缺少麦克风权限')
    }
    const capturer = await audio.createAudioCapturer({
      streamInfo: {
        samplingRate: audio.AudioSamplingRate.SAMPLE_RATE_16000,
        channels: audio.AudioChannel.CHANNEL_1,
        sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
        encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
      },
      capturerInfo: {
        source: audio.SourceType.SOURCE_TYPE_MIC,
        capturerFlags: 0
      }
    })
    if (activeSession !== this || this.released) {
      await capturer.release()
      return
    }
    this.capturer = capturer
    capturer.on('readData', this.onReadData)
    capturer.on('stateChange', this.onStateChange)
    await capturer.start()
  }

  poll(): DictationPollPayload {
    return {
      seconds: Math.floor(this.totalBytes / BYTES_PER_SECOND),
      level: this.level,
      atLimit: this.atLimit,
      failed: this.failed,
      active: !this.released
    }
  }

  async discard(): Promise<void> {
    this.stopped = true
    if (activeSession === this) {
      activeSession = undefined
    }
    this.chunks = []
    this.totalBytes = 0
    this.level = 0
    await this.releaseCapturer()
  }

  async finish(): Promise<HostActionResponse> {
    this.stopped = true
    if (activeSession === this) {
      activeSession = undefined
    }
    await this.releaseCapturer()
    const chunks = this.chunks
    const total = this.totalBytes
    const atLimit = this.atLimit
    const failed = this.failed
    this.chunks = []
    this.totalBytes = 0
    this.level = 0
    if (failed || total <= 0) {
      return { ok: false, error: '未采集到有效录音，请检查麦克风权限后重试。' }
    }
    if (!/^[a-zA-Z0-9-]+$/.test(this.id)) {
      return { ok: false, error: '录音标识无效' }
    }
    const dir = `${this.context.cacheDir}/biliscript-export`
    if (!fs.accessSync(dir)) {
      fs.mkdirSync(dir, true)
    }
    const path = `${dir}/dictation-${this.id}.pcm`
    const file = fs.openSync(path, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC)
    try {
      for (const chunk of chunks) {
        fs.writeSync(file.fd, chunk.buffer, { offset: chunk.byteOffset, length: chunk.byteLength })
      }
    } finally {
      fs.closeSync(file)
    }
    return { ok: true, content: JSON.stringify({ path, atLimit, bytes: total }) }
  }

  private async releaseCapturer(): Promise<void> {
    if (this.released) {
      return
    }
    this.released = true
    const capturer = this.capturer
    this.capturer = undefined
    if (!capturer) {
      return
    }
    try {
      capturer.off('readData', this.onReadData)
      capturer.off('stateChange', this.onStateChange)
    } catch {
      hilog.warn(0, 'BiliScript', '注销录音回调失败')
    }
    try {
      if (capturer.state === audio.AudioState.STATE_RUNNING) {
        await capturer.stop()
      }
    } catch {
      hilog.warn(0, 'BiliScript', '停止录音器失败')
    }
    try {
      await capturer.release()
    } catch {
      hilog.warn(0, 'BiliScript', '释放录音器失败')
    }
  }
}

export function stopDictation(): void {
  const current = activeSession
  if (current) {
    void current.discard()
  }
}

export async function dictationAction(
  context: common.UIAbilityContext,
  raw: string
): Promise<HostActionResponse> {
  const request = JSON.parse(raw) as DictationRequest
  switch (request.op) {
    case 'checkPermission':
      return { ok: true, content: checkMicrophonePermissionSync() ? '1' : '0' }
    case 'requestPermission': {
      const granted = await requestMicrophonePermission(context)
      return { ok: true, content: granted ? '1' : '0' }
    }
    case 'start': {
      const id = request.id ?? ''
      const maxSeconds = Number(request.maxSeconds ?? 120)
      if (!/^[a-zA-Z0-9-]+$/.test(id)) {
        return { ok: false, error: '录音标识无效' }
      }
      if (activeSession) {
        await activeSession.discard()
      }
      const session = new RecordingSession(context, id, maxSeconds)
      activeSession = session
      try {
        await session.start()
        if (activeSession !== session) {
          await session.discard()
          return { ok: false, cancelled: true }
        }
        return { ok: true }
      } catch {
        await session.discard()
        return { ok: false, error: '无法启动麦克风录音，请检查权限与设备状态。' }
      }
    }
    case 'poll': {
      const current = activeSession
      if (!current || current.id !== request.id) {
        return { ok: false, cancelled: true }
      }
      return { ok: true, content: JSON.stringify(current.poll()) }
    }
    case 'finish': {
      const current = activeSession
      if (!current || current.id !== request.id) {
        return { ok: false, cancelled: true }
      }
      return await current.finish()
    }
    case 'cancel': {
      const current = activeSession
      if (current && (!request.id || current.id === request.id)) {
        await current.discard()
      }
      return { ok: true, cancelled: true }
    }
    default:
      return { ok: false, error: `未知听写操作 ${request.op}` }
  }
}
