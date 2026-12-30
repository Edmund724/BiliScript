import { ArkUIViewController, Compose } from '@cpf-kmp-cmp/compose'
import { hilog } from '@kit.PerformanceAnalysisKit'
import nativeApi from 'libentry.so'

@Entry
@Component
struct Index {
  private controller: ArkUIViewController | undefined = undefined
  @StorageLink('readerWidth') private readerWidth: number = 0

  aboutToAppear(): void {
    if (this.controller) {
      return
    }
    try {
      const context = this.getUIContext().getHostContext()!
      this.controller = nativeApi.MainArkUIViewController(AppStorage.get<string>('readerMode') ?? 'home',
        context.databaseDir, context.applicationInfo.name)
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
    .width(this.readerWidth || '100%')
    .height('100%')
    .onSizeChange((_: SizeOptions, size: SizeOptions) => {
      const mode = AppStorage.get<string>('readerMode')
      if (mode === 'fixture' || mode === 'chat' || mode === 'media') {
        hilog.info(0, 'BiliScript', 'Reader vp=%{public}s x %{public}s', String(size.width), String(size.height))
      }
    })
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
