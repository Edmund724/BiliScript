import { bundleManager, ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'
import { extractIncomingShareText, handleHostAction } from './HostBridge'
import { stopDictation } from './DictationRecorder'
import { stopSpeech } from './SpeechPlayer'

export default class EntryAbility extends UIAbility {
  private rounds: number = 0
  private network: string = ''
  private archive: string = ''
  private modelReplay: string = ''
  private shareReplay: boolean = false
  private authReplay: string = ''
  private asrReplay: string = ''
  private readerScenario: string = ''
  private readerPhase: string = ''
  private bridgeRegistered: boolean = false
  private pendingShareWant: Want | undefined = undefined

  private ensureHostBridge(): void {
    if (this.bridgeRegistered) {
      return
    }
    this.bridgeRegistered = true
    const ctx = this.context
    const bundleInfo = bundleManager.getBundleInfoForSelfSync(bundleManager.BundleFlag.GET_BUNDLE_INFO_DEFAULT)
    nativeApi.registerHostBridge(
      ctx.databaseDir,
      ctx.cacheDir,
      ctx.applicationInfo.name,
      bundleInfo.versionName,
      bundleInfo.versionCode,
      (requestId: number, actionJson: string) => {
        void handleHostAction(ctx, actionJson).then((resultJson: string) => {
          nativeApi.completeHostAction(requestId, resultJson)
        })
      }
    )
  }

  private async dispatchIncomingShare(want: Want): Promise<void> {
    const incoming = await extractIncomingShareText(want)
    if (incoming === null) {
      return
    }
    nativeApi.deliverSharedPayload(incoming)
  }

  onCreate(want: Want): void {
    this.ensureHostBridge()
    const formula = want.parameters?.['formula']
    const mode = typeof formula === 'string' && (formula === 'light' || formula === 'dark') ? formula : ''
    const archive = want.parameters?.['archive']
    if (typeof archive === 'string' && (archive === 'seed' || archive === 'delete' || archive === 'verify')) {
      this.archive = archive
    }
    const network = want.parameters?.['network']
    if (typeof network === 'string' && (network === 'seed' || network === 'verify')) {
      this.network = network
    }
    const model = want.parameters?.['model']
    if (typeof model === 'string' && (model === 'seed' || model === 'verify')) {
      this.modelReplay = model
    }
    const share = want.parameters?.['share']
    if (share === 'verify' || share === true) {
      this.shareReplay = true
    }
    const auth = want.parameters?.['auth']
    if (typeof auth === 'string' && (auth === 'seed' || auth === 'verify')) {
      this.authReplay = auth
    }
    const asr = want.parameters?.['asr']
    if (typeof asr === 'string' && (asr === 'seed' || asr === 'verify')) {
      this.asrReplay = asr
    }
    for (const name of ['Analysis', 'Chat', 'Continue', 'Dictation', 'Settings', 'Transcription', 'Speech']) {
      const phase = want.parameters?.[name.toLowerCase()]
      if (typeof phase === 'string' && (phase === 'verify' || (name !== 'Analysis' && name !== 'Continue' && name !== 'Dictation' && phase === 'seed'))) {
        this.readerScenario = name
        this.readerPhase = phase
        break
      }
    }
    try {
      this.context.getApplicationContext().setColorMode(mode === 'dark' ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK :
        mode === 'light' ? ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT : ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET)
    } catch (error) {
      hilog.warn(0, 'BiliScript', '无法跟随系统配色，错误码 %{public}d', (error as BusinessError).code)
    }
    const requested = want.parameters?.['rounds']
    if (typeof requested === 'number' && (requested === 2 || requested === 10 || requested === 50)) {
      this.rounds = requested
    }
    const replay = this.rounds > 0 || this.network !== '' || this.archive !== '' || this.readerScenario !== '' ||
      this.modelReplay !== '' || this.shareReplay || this.authReplay !== '' || this.asrReplay !== ''
    const reader = want.parameters?.['reader']
    const page = reader === 'fixture' || reader === 'restore' || reader === 'chat' ||
      reader === 'media' || reader === 'share' ? reader : 'home'
    AppStorage.setOrCreate('readerMode', mode || (replay ? 'sample' : page))
    if (!replay && (page === 'home' || page === 'share')) {
      this.pendingShareWant = want
    }
  }

  onDestroy(): void {
    stopDictation()
    nativeApi.updateForeground(false)
    stopSpeech()
  }

  onForeground(): void {
    nativeApi.updateForeground(true)
  }

  onBackground(): void {
    stopDictation()
    nativeApi.updateForeground(false)
    if (AppStorage.get<string>('readerMode') === 'chat') {
      hilog.info(0, 'BiliScript', 'ChatBackground end ok')
    }
  }

  async onNewWant(want: Want): Promise<void> {
    this.ensureHostBridge()
    const mode = AppStorage.get<string>('readerMode')
    if (mode === 'fixture' || mode === 'chat' || mode === 'media' || mode === 'share') {
      const requested = want.parameters?.['readerWidth']
      if (requested === 0) {
        AppStorage.setOrCreate('readerWidth', 0)
        return
      }
      const width: number | undefined = typeof requested === 'number' &&
        (requested === 599 || requested === 600 || requested === 601) ? requested : undefined
      const inset = want.parameters?.['readerInset']
      const orientation = want.parameters?.['orientation']
      const isOrientation = orientation === 'landscape' || orientation === 'portrait'
      if (width !== undefined || isOrientation) {
        try {
          const main = await window.getLastWindow(this.context)
          if (width !== undefined && typeof inset === 'number' && inset >= 0) {
            const padding = main.getUIContext().px2vp(inset)
            AppStorage.setOrCreate('readerWidth', width + padding)
            hilog.info(0, 'BiliScript', 'Reader target=%{public}d inset=%{public}s', width, padding.toString())
          } else if (orientation === 'landscape' || orientation === 'portrait') {
            await main.setPreferredOrientation(orientation === 'landscape'
              ? window.Orientation.LANDSCAPE : window.Orientation.PORTRAIT)
          }
        } catch (error) {
          hilog.error(0, 'BiliScript', '调整回放窗口失败，错误码 %{public}d', (error as BusinessError).code)
        }
        return
      }
    }
    await this.dispatchIncomingShare(want)
  }

  private async runReplay(): Promise<void> {
    if (this.readerScenario) {
      try {
        const worker = await this.context.resourceManager.getRawFileContent('biliscript-core.js')
        const result = await nativeApi.runReaderReplay(worker, this.context.databaseDir,
          this.context.applicationInfo.name, this.readerScenario, this.readerPhase)
        hilog.info(0, 'BiliScript', '%{public}s end %{public}s', this.readerScenario, result)
      } catch (error) {
        hilog.error(0, 'BiliScript', '%{public}s failed %{public}s', this.readerScenario, (error as Error).message)
      }
      return
    }
    if (this.archive) {
      try {
        const result = await nativeApi.runArchiveReplay(this.context.databaseDir, this.context.applicationInfo.name,
          this.archive)
        hilog.info(0, 'BiliScript', 'Archive end %{public}s', result)
      } catch (error) {
        hilog.error(0, 'BiliScript', 'Archive failed %{public}s', (error as Error).message)
      }
      return
    }
    if (this.modelReplay) {
      hilog.info(0, 'BiliScript', 'Model begin %{public}s api=%{public}d', this.modelReplay, deviceInfo.sdkApiVersion)
      try {
        const worker = await this.context.resourceManager.getRawFileContent('biliscript-core.js')
        const result = await nativeApi.runModelReplay(
          worker,
          this.context.databaseDir,
          this.context.applicationInfo.name,
          this.modelReplay
        )
        hilog.info(0, 'BiliScript', 'Model end %{public}s', result)
      } catch (error) {
        hilog.error(0, 'BiliScript', 'Model failed %{public}s', (error as Error).message)
      }
      return
    }
    if (this.shareReplay) {
      hilog.info(0, 'BiliScript', 'Share begin verify api=%{public}d', deviceInfo.sdkApiVersion)
      try {
        const worker = await this.context.resourceManager.getRawFileContent('biliscript-core.js')
        const result = await nativeApi.runShareReplay(
          worker,
          this.context.cacheDir,
          this.context.databaseDir,
          this.context.applicationInfo.name
        )
        hilog.info(0, 'BiliScript', 'Share end %{public}s', result)
      } catch (error) {
        hilog.error(0, 'BiliScript', 'Share failed %{public}s', (error as Error).message)
      }
      return
    }
    if (this.authReplay) {
      hilog.info(0, 'BiliScript', 'Auth begin %{public}s api=%{public}d', this.authReplay, deviceInfo.sdkApiVersion)
      try {
        const worker = await this.context.resourceManager.getRawFileContent('biliscript-core.js')
        const result = await nativeApi.runAuthReplay(
          worker,
          this.context.databaseDir,
          this.context.applicationInfo.name,
          this.authReplay
        )
        hilog.info(0, 'BiliScript', 'Auth end %{public}s', result)
      } catch (error) {
        hilog.error(0, 'BiliScript', 'Auth failed %{public}s', (error as Error).message)
      }
      return
    }
    if (this.asrReplay) {
      hilog.info(0, 'BiliScript', 'Asr begin %{public}s api=%{public}d', this.asrReplay, deviceInfo.sdkApiVersion)
      try {
        const result = await nativeApi.runAsrReplay(
          this.context.databaseDir,
          this.context.applicationInfo.name,
          this.asrReplay
        )
        hilog.info(0, 'BiliScript', 'Asr end %{public}s', result)
      } catch (error) {
        hilog.error(0, 'BiliScript', 'Asr failed %{public}s', (error as Error).message)
      }
      return
    }
    const tag = this.network ? 'Network' : 'JSVM'
    if (this.network) {
      hilog.info(0, 'BiliScript', 'Network begin %{public}s api=%{public}d', this.network, deviceInfo.sdkApiVersion)
    } else {
      hilog.info(0, 'BiliScript', 'JSVM begin rounds=%{public}d api=%{public}d', this.rounds, deviceInfo.sdkApiVersion)
    }
    try {
      const worker = await this.context.resourceManager.getRawFileContent('biliscript-core.js')
      const scenario = await this.context.resourceManager.getRawFileContent(this.network ? 'network.js' : 'replay.js')
      const result = this.network ? await nativeApi.runReplay(worker, scenario, 1, this.network) :
        await nativeApi.runReplay(worker, scenario, this.rounds)
      hilog.info(0, 'BiliScript', '%{public}s end %{public}s', tag, result)
    } catch (error) {
      hilog.error(0, 'BiliScript', '%{public}s failed %{public}s', tag, (error as Error).message)
    }
  }

  async onWindowStageCreate(stage: window.WindowStage): Promise<void> {
    try {
      await stage.loadContent('pages/Index')
    } catch (error) {
      hilog.error(0, 'BiliScript', '加载阅读器失败，错误码 %{public}d', (error as BusinessError).code)
      return
    }
    if (this.pendingShareWant) {
      const want = this.pendingShareWant
      this.pendingShareWant = undefined
      await this.dispatchIncomingShare(want)
    }
    if (this.rounds > 0 || this.network || this.archive || this.modelReplay || this.shareReplay ||
      this.authReplay || this.asrReplay || this.readerScenario) {
      await this.runReplay()
    }
  }
}
