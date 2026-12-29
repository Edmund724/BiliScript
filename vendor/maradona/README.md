# Maradona

源码来自 [rock3r/maradona v0.1.0](https://github.com/rock3r/maradona/tree/b226d7ce3b2e721166a299cf652cda2dcaf4f480/maradona/src/commonMain/kotlin/dev/maradona)。保留 `commonMain` 中流程图、时序图、思维导图和状态图的解析器、模型、布局与 Compose 组件。状态图共享 `ClassLayout` 的连线几何算法。各宿主从 `src/commonMain/kotlin` 编译同一份源码，使用各自的 Kotlin 与 Compose 依赖。

上游 Apache-2.0 许可见 [LICENSE](LICENSE)。[NOTICE](NOTICE) 随附上游声明及 [Dagre](https://github.com/dagrejs/dagre/blob/v0.8.5/LICENSE) 和 [Flexoki](https://github.com/kepano/flexoki/blob/main/LICENSE) 的 MIT 许可。

[移动端入口](../../packages/mobile-ui/src/commonMain/kotlin/com/biliscript/mobile/richmedia/MermaidDiagram.kt) 负责输入上限、配色与视口。图表内的链接、回调及外部图片不接入宿主。

移动端仅接入指定的四种语法。流程图解析器识别无空格的箭头，拒绝未闭合或重名子图，在分配成组连接的边之前检查数量。状态图检查状态块和多行注释的起止，状态图与思维导图检查多行无障碍说明的结束标记。三种图的 `class` 指令先按目标和样式名去重，每张图累计最多展开 512 个组合。升级上游时用 `MermaidRenderingTest` 核对这些边界。
