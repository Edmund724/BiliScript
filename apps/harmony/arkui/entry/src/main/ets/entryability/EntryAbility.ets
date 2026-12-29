import { ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'

export default class EntryAbility extends UIAbility {
  private rounds: number = 0
  private network: string = ''
  private archive: string = ''

  onCreate(want: Want): void {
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
    const replay = this.rounds > 0 || this.network !== '' || this.archive !== ''
    const reader = want.parameters?.['reader']
    const page = reader === 'fixture' || reader === 'restore' ? reader : 'home'
    AppStorage.setOrCreate('readerMode', mode || (replay ? 'sample' : page))
  }

  async onNewWant(want: Want): Promise<void> {
    if (AppStorage.get<string>('readerMode') !== 'fixture') {
      return
    }
    const requested = want.parameters?.['readerWidth']
    const width: number | undefined = typeof requested === 'number' ? requested : undefined
    if (width === 0) {
      AppStorage.setOrCreate('readerWidth', 0)
      return
    }
    const orientation = want.parameters?.['orientation']
    try {
      const main = await window.getLastWindow(this.context)
      if (width === 599 || width === 600 || width === 601) {
        // ReaderWorkspace 使用安全区内宽度。横屏时前摄开孔可能占用左侧或右侧。
        const cutout = main.getWindowAvoidArea(window.AvoidAreaType.TYPE_CUTOUT)
        const system = main.getWindowAvoidArea(window.AvoidAreaType.TYPE_SYSTEM)
        const inset = Math.max(cutout.leftRect.width, system.leftRect.width) +
          Math.max(cutout.rightRect.width, system.rightRect.width)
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
    if (this.rounds > 0 || this.network || this.archive) {
      await this.runReplay()
    }
  }
}
