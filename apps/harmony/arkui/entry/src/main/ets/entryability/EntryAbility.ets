import { ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'

export default class EntryAbility extends UIAbility {
  private rounds: number = 2
  private network: string = ''
  private archive: string = ''

  onCreate(want: Want): void {
    const formula = want.parameters?.['formula']
    const mode = typeof formula === 'string' && (formula === 'light' || formula === 'dark') ? formula : ''
    AppStorage.setOrCreate('formulaMode', mode)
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
    if (typeof requested === 'number' && (requested === 10 || requested === 50)) {
      this.rounds = requested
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
    await this.runReplay()
  }
}
