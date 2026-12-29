import { ArkUIViewController, Compose } from '@cpf-kmp-cmp/compose'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'

@Entry
@Component
struct Index {
  private controller: ArkUIViewController | undefined = undefined

  aboutToAppear(): void {
    if (this.controller) {
      return
    }
    try {
      this.controller = nativeApi.MainArkUIViewController(AppStorage.get<string>('formulaMode') ?? '')
    } catch (error) {
      hilog.error(0, 'BiliScript', '阅读器初始化失败，请检查 libentry、libkn 和 libskikobridge 的加载日志。')
    }
  }

  build() {
    Stack() {
      if (this.controller) {
        Compose({
          controller: this.controller,
          libraryName: 'entry',
          onBackPressed: () => false
        })
      } else {
        Text('无法打开阅读器，请检查设备架构与原生库。').padding(24)
      }
    }
    .width('100%')
    .height('100%')
  }

  onPageShow(): void {
    this.controller?.onPageShow()
  }

  onPageHide(): void {
    this.controller?.onPageHide()
  }

  onBackPress(): boolean {
    return this.controller?.onBackPress() ?? false
  }
}
