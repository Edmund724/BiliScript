import { ConfigurationConstant, UIAbility, Want } from '@kit.AbilityKit'
import { window } from '@kit.ArkUI'
import { BusinessError, deviceInfo } from '@kit.BasicServicesKit'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'

export default class EntryAbility extends UIAbility {
  private rounds: number = 2

  onCreate(want: Want): void {
    try {
      this.context.getApplicationContext().setColorMode(ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET)
    } catch (error) {
      hilog.warn(0, 'BiliScript', '无法跟随系统配色，错误码 %{public}d', (error as BusinessError).code)
    }
    const requested = want.parameters?.['rounds']
    if (typeof requested === 'number' && (requested === 10 || requested === 50)) {
      this.rounds = requested
    }
  }

  private async runReplay(): Promise<void> {
    hilog.info(0, 'BiliScript', 'JSVM begin rounds=%{public}d api=%{public}d', this.rounds, deviceInfo.sdkApiVersion)
    try {
      const worker = await this.context.resourceManager.getRawFileContent('biliscript-core.js')
      const scenario = await this.context.resourceManager.getRawFileContent('replay.js')
      const result = await nativeApi.runReplay(worker, scenario, this.rounds)
      hilog.info(0, 'BiliScript', 'JSVM end %{public}s', result)
    } catch (error) {
      hilog.error(0, 'BiliScript', 'JSVM failed %{public}s', (error as Error).message)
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
