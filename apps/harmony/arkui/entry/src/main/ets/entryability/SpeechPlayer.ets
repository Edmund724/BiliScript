import { common } from '@kit.AbilityKit'
import { deviceInfo } from '@kit.BasicServicesKit'
import { textToSpeech } from '@kit.CoreSpeechKit'
import { fileIo as fs } from '@kit.CoreFileKit'
import { media } from '@kit.MediaKit'
import { hilog } from '@kit.PerformanceAnalysisKit'

import type { HostActionResponse } from './HostBridge'

interface SpeechRequest {
  op: string
  id: string
  path: string
  text: string
  voice: string
  speed: number
  speedApplied: boolean
  volume: number
}

interface Voice {
  id: string
  name: string
  language: string
}

class Playback {
  id: string
  state: string = 'preparing'
  speed: number = -1
  volume: number = -1
  position: number = 0
  paused: boolean = false
  resumed: boolean = false

  constructor(id: string) {
    this.id = id
  }
}

const defaultLanguage = 'zh-CN'
const defaultPerson = 13

async function systemVoices(): Promise<Voice[]> {
  let engine: textToSpeech.TextToSpeechEngine | undefined
  try {
    engine = await textToSpeech.createEngine({ language: defaultLanguage, person: defaultPerson, online: 1 })
    const voices = await engine.listVoices({ requestId: 'voices', online: 1 })
    return voices.filter(v => !v.status || v.status === 'INSTALLED').map((v): Voice => {
      return { id: `${v.language}:${v.person}`, name: v.description || `${v.language} · ${v.person}`, language: v.language }
    })
  } catch {
    return []
  } finally {
    engine?.shutdown()
  }
}

const legacyRates = new Map<number, media.PlaybackSpeed>([
  [0.5, media.PlaybackSpeed.SPEED_FORWARD_0_50_X],
  [0.75, media.PlaybackSpeed.SPEED_FORWARD_0_75_X],
  [1, media.PlaybackSpeed.SPEED_FORWARD_1_00_X],
  [1.25, media.PlaybackSpeed.SPEED_FORWARD_1_25_X],
  [1.5, media.PlaybackSpeed.SPEED_FORWARD_1_50_X],
  [1.75, media.PlaybackSpeed.SPEED_FORWARD_1_75_X],
  [2, media.PlaybackSpeed.SPEED_FORWARD_2_00_X]
])

let active: SpeechSession | undefined

class SpeechSession {
  readonly status: Playback
  private resolve: (value: HostActionResponse) => void
  private engine: textToSpeech.TextToSpeechEngine | undefined
  private player: media.AVPlayer | undefined
  private file: fs.File | undefined

  constructor(id: string, resolve: (value: HostActionResponse) => void) {
    this.status = new Playback(id)
    this.resolve = resolve
  }

  private snapshot(): string {
    const player = this.player
    if (player && (player.state === 'playing' || player.state === 'paused' || player.state === 'completed')) {
      this.status.position = Math.max(0, player.currentTime)
    }
    return JSON.stringify(this.status)
  }

  async finish(state: string, error?: string): Promise<void> {
    if (active !== this) return
    active = undefined
    this.status.state = state
    const content = this.snapshot()
    try {
      if (this.engine) {
        try {
          if (state !== 'completed') this.engine.stop()
        } finally {
          this.engine.shutdown()
        }
      }
      await this.player?.release()
    } catch {
      hilog.warn(0, 'BiliScript', '释放朗读资源失败')
    }
    if (this.file) {
      try {
        fs.closeSync(this.file)
      } catch {
        hilog.warn(0, 'BiliScript', '关闭朗读音频失败')
      }
    }
    this.resolve({ ok: state === 'completed', cancelled: state === 'stopped', content, error })
  }

  async control(op: string): Promise<HostActionResponse> {
    if (op === 'stop') {
      await this.finish('stopped')
      return { ok: true, content: JSON.stringify(this.status) }
    }
    if (op === 'status') return { ok: true, content: this.snapshot() }
    if (op !== 'pause' && op !== 'resume') return { ok: false, error: '未知的朗读操作。' }
    const pause = op === 'pause'
    if (this.status.state !== (pause ? 'playing' : 'paused')) {
      return { ok: false, error: '朗读状态已变化，请稍后重试。' }
    }
    if (this.engine) {
      if (typeof this.engine.pause !== 'function' || typeof this.engine.resume !== 'function') {
        return { ok: false, error: '当前系统朗读不支持暂停，请停止朗读或升级系统。' }
      }
      if (pause) this.engine.pause()
      else this.engine.resume()
    } else if (this.player) {
      if (pause) await this.player.pause()
      else await this.player.play()
    }
    if (active !== this) return { ok: false, cancelled: true }
    this.status.state = pause ? 'paused' : 'playing'
    if (pause) this.status.paused = true
    else this.status.resumed = true
    return { ok: true, content: this.snapshot() }
  }

  async speak(request: SpeechRequest): Promise<void> {
    const voice = (request.voice || '').split(':')
    const language = voice[0] || defaultLanguage
    const person = request.voice ? Number(voice[1]) : defaultPerson
    const engine = await textToSpeech.createEngine({ language, person, online: 1 })
    if (active !== this) {
      engine.shutdown()
      return
    }
    this.engine = engine
    engine.setListener({
      onStart: () => {
        this.status.state = 'playing'
        this.status.speed = request.speed
        this.status.volume = request.volume
      },
      onComplete: (_id: string, response: textToSpeech.CompleteResponse) => {
        // 类型 0 只表示合成结束，类型 1 表示设备播放完成。
        if (response.type === 1) void this.finish('completed')
      },
      onStop: () => { void this.finish('stopped') },
      onError: () => { void this.finish('error', '系统朗读失败，请检查离线音色是否已安装。') }
    })
    const extraParams: Record<string, Object> = {}
    extraParams['speed'] = request.speed
    extraParams['volume'] = request.volume
    extraParams['languageContext'] = language
    extraParams['playType'] = 1
    engine.speak(request.text, { requestId: request.id.replace(/-/g, ''), extraParams })
  }

  async play(context: common.UIAbilityContext, request: SpeechRequest): Promise<void> {
    const base = `${context.cacheDir}/biliscript-export/speech-${request.id}`
    if (!/^[a-zA-Z0-9-]+$/.test(request.id) ||
      (request.path !== base + '.mp3' && request.path !== base + '.wav')) {
      throw new Error('无效的朗读文件')
    }
    const player = await media.createAVPlayer()
    if (active !== this) {
      await player.release()
      return
    }
    this.player = player
    const fail = (): void => {
      void this.finish('error', '无法播放朗读音频，请检查服务返回的音频格式。')
    }
    player.on('error', fail)
    player.on('volumeChange', (volume: number) => { this.status.volume = volume })
    if (deviceInfo.sdkApiVersion >= 20) {
      player.on('playbackRateDone', (speed: number) => { this.status.speed = speed })
    } else {
      player.on('speedDone', (mode: number) => {
        legacyRates.forEach((rateMode, rate) => {
          if (mode === rateMode) this.status.speed = rate
        })
      })
    }
    const speed = request.speedApplied ? 1 : request.speed
    player.on('stateChange', (state: media.AVPlayerState) => {
      if (active !== this) return
      if (state === 'initialized') {
        player.prepare().catch(fail)
      } else if (state === 'prepared') {
        try {
          player.setVolume(request.volume)
          if (deviceInfo.sdkApiVersion >= 20) {
            player.setPlaybackRate(speed)
          } else {
            const mode = legacyRates.get(speed)
            if (mode === undefined) {
              void this.finish('error', '当前系统不支持该倍速，请重新选择语速。')
              return
            }
            player.setSpeed(mode)
          }
          player.play().catch(fail)
        } catch {
          fail()
        }
      } else if (state === 'playing' || state === 'paused') {
        this.status.state = state
      } else if (state === 'completed') {
        void this.finish('completed')
      } else if (state === 'error') {
        fail()
      }
    })
    this.file = fs.openSync(request.path, fs.OpenMode.READ_ONLY)
    player.url = `fd://${this.file.fd}`
  }
}

export function stopSpeech(): void {
  if (active) void active.finish('stopped')
}

export async function speechAction(context: common.UIAbilityContext, raw: string): Promise<HostActionResponse> {
  const request = JSON.parse(raw) as SpeechRequest
  if (request.op === 'voices') return { ok: true, content: JSON.stringify(await systemVoices()) }
  if (request.op === 'system' || request.op === 'play') {
    stopSpeech()
    return new Promise<HostActionResponse>((resolve) => {
      const session = new SpeechSession(request.id, resolve)
      active = session
      const system = request.op === 'system'
      const task = system ? session.speak(request) : session.play(context, request)
      task.catch(() => {
        void session.finish('error', system ? '系统朗读不可用，请检查离线音色或更换朗读服务。' : '朗读音频打开失败，请重试。')
      })
    })
  }
  if (!active || active.status.id !== request.id) {
    if (request.op === 'status') {
      const idle = new Playback(request.id)
      idle.state = 'idle'
      return { ok: true, content: JSON.stringify(idle) }
    }
    return { ok: false, cancelled: true }
  }
  return active.control(request.op)
}
