import { ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'
import { extractIncomingShareText, handleHostAction } from './HostBridge'

export default class EntryAbility extends UIAbility {
  private rounds: number = 0
  private network: string = ''
  private archive: string = ''
  private modelReplay: string = ''
  private shareReplay: boolean = false
  private bridgeRegistered: boolean = false
  private pendingShareWant: Want | undefined = undefined

  private ensureHostBridge(): void {
    if (this.bridgeRegistered) {
      return
    }
    this.bridgeRegistered = true
    const ctx = this.context
    nativeApi.registerHostBridge(
      ctx.databaseDir,
      ctx.cacheDir,
      ctx.applicationInfo.name,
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
    const modeParam = want.parameters?.['openMode']
    const openModeOverride = typeof modeParam === 'string' ? modeParam : ''
    nativeApi.deliverSharedPayload(incoming, openModeOverride)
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
    const replay = this.rounds > 0 || this.network !== '' || this.archive !== '' ||
      this.modelReplay !== '' || this.shareReplay
    const reader = want.parameters?.['reader']
    const page = reader === 'fixture' || reader === 'restore' ? reader : 'home'
    AppStorage.setOrCreate('readerMode', mode || (replay ? 'sample' : page))
    if (!replay && reader !== 'fixture' && reader !== 'restore') {
      this.pendingShareWant = want
    }
  }

  async onNewWant(want: Want): Promise<void> {
    this.ensureHostBridge()
    if (AppStorage.get<string>('readerMode') === 'fixture') {
      const width = want.parameters?.['readerWidth']
      if (width === 0) {
        AppStorage.setOrCreate('readerWidth', 0)
        return
      }
      const orientation = want.parameters?.['orientation']
      const isWidth = typeof width === 'number' && (width === 599 || width === 600 || width === 601)
      const isOrientation = orientation === 'landscape' || orientation === 'portrait'
      if (isWidth || isOrientation) {
        try {
          const main = await window.getLastWindow(this.context)
          if (typeof width === 'number' && (width === 599 || width === 600 || width === 601)) {
            // ReaderWorkspace 使用安全区内宽度。横屏时前摄开孔可能距屏幕边缘有偏移，需计入 left + width。
            const props = main.getWindowProperties().windowRect
            const cutout = main.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT)
            const system = main.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM)
            const leftCutout = cutout.leftRect.width > 0 ? cutout.leftRect.left + cutout.leftRect.width : 0
            const rightCutout = cutout.rightRect.width > 0 && props.width > cutout.rightRect.left
              ? props.width - cutout.rightRect.left : cutout.rightRect.width
            const leftSystem = system.leftRect.width > 0 ? system.leftRect.left + system.leftRect.width : 0
            const rightSystem = system.rightRect.width > 0 && props.width > system.rightRect.left
              ? props.width - system.rightRect.left : system.rightRect.width
            const inset = Math.max(leftCutout, leftSystem) + Math.max(rightCutout, rightSystem)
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
    if (this.rounds > 0 || this.network || this.archive || this.modelReplay || this.shareReplay) {
      await this.runReplay()
    }
  }
}
