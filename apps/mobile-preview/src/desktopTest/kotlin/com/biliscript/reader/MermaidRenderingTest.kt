package com.biliscript.reader

import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toAwtImage
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.v2.runDesktopComposeUiTest
import com.biliscript.mobile.richmedia.rememberMermaidDiagram
import com.biliscript.mobile.sample.SampleTheme
import com.biliscript.mobile.theme.ReaderThemeMode
import java.io.File
import javax.imageio.ImageIO
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalTestApi::class)
class MermaidRenderingTest {
    @Test fun nativeLabelsSurviveThemeAndDiagramChanges() {
        runDesktopComposeUiTest(width = 360, height = 300) {
            var mode by mutableStateOf(ReaderThemeMode.LIGHT)
            var source by mutableStateOf("%% 注释\nflowchart TD\n  A[输入] --> B[结果]")
            setContent {
                SampleTheme(mode) {
                    rememberMermaidDiagram(source)?.content?.invoke(Modifier.fillMaxSize().testTag("diagram"))
                }
            }
            onNodeWithText("输入", useUnmergedTree = true).assertIsDisplayed()
            onNodeWithText("结果", useUnmergedTree = true).assertIsDisplayed()
            val directory = File("build/reports/markdown-screenshots").apply { mkdirs() }
            val light = onNodeWithTag("diagram").captureToImage().toAwtImage()
            assertTrue(ImageIO.write(light, "png", File(directory, "mermaid-light.png")))
            runOnIdle { mode = ReaderThemeMode.DARK }
            val dark = onNodeWithTag("diagram").captureToImage().toAwtImage()
            assertTrue(ImageIO.write(dark, "png", File(directory, "mermaid-dark.png")))
            assertFalse(light.getRGB(0, 0, 360, 300, null, 0, 360)
                .contentEquals(dark.getRGB(0, 0, 360, 300, null, 0, 360)))

            runOnIdle { source = "graph LR\nA-->B" }
            onNodeWithText("B", useUnmergedTree = true).assertIsDisplayed()
            runOnIdle { source = "sequenceDiagram\n读者->>助手: 读取字幕\n助手-->>读者: 返回章节" }
            onNodeWithText("返回章节", useUnmergedTree = true).assertIsDisplayed()
            runOnIdle { source = "mindmap\n  root((课程))\n    章节\n    练习" }
            onNodeWithText("练习", useUnmergedTree = true).assertIsDisplayed()
            runOnIdle { source = "stateDiagram-v2\n[*] --> 等待\n等待 --> 完成\n完成 --> [*]" }
            onNodeWithText("完成", useUnmergedTree = true).assertIsDisplayed()
        }
    }

    @Test fun malformedOrExcessiveDiagramsAndInteractiveLinksFallBack() {
        runDesktopComposeUiTest(width = 360, height = 300) {
            var source by mutableStateOf("graph TD\nA -->")
            setContent {
                SampleTheme(ReaderThemeMode.LIGHT) {
                    rememberMermaidDiagram(source)?.content?.invoke(Modifier.fillMaxSize()) ?: Text("源码")
                }
            }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "flowchart LR\nA[输入] --> B[未闭合" }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "flowchart LR\nsubgraph A\nB --> C" }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "flowchart LR\nsubgraph A\nsubgraph A\nB --> C\nend\nend" }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "graph LR\nA --> B\nclick A \"https://example.org\"" }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "sequenceDiagram\nparticipant A\nloop 共有\nA->>A: 缺少结束" }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "stateDiagram-v2\nA -->" }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "mindmap\n  总计\n" + "    分支\n".repeat(100) }
            onNodeWithText("源码").assertIsDisplayed()
            runOnIdle { source = "graph TD\nA[" + "字".repeat(50_000) + "]" }
            onNodeWithText("源码").assertIsDisplayed()
        }
    }
}
