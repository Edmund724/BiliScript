package com.biliscript.reader

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.setTextAndPlaceCursorAtEnd
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import kotlinx.coroutines.*

internal val blue = Color(0xff2169d7)
internal val ink = Color(0xff1d2b40)
internal val muted = Color(0xff5c6d82)
internal val shade = Color(0xfff4f7fb)
internal val stroke = Color(0xffdfe6ee)
internal val tint = Color(0xffe6efff)
internal val radius = RoundedCornerShape(10.dp)
internal val numbers = TextStyle(fontFeatureSettings = "tnum")

@Composable
internal fun ReaderApp(
    reader: Reader, font: FontFamily, logo: ImageBitmap,
    initial: Video? = null, reading: ReadingState? = null,
    export: (suspend (Transcript, String) -> Unit)? = null, share: ((String) -> Unit)? = null
) {
    var video by remember { mutableStateOf(initial) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(reader, attempt) {
        if (video != null) return@LaunchedEffect
        error = null
        try {
            video = reader.open()
        } catch (e: CancellationException) {
            throw e
        } catch (e: SubtitleUnavailable) {
            error = e.message
        } catch (e: Exception) {
            error = if (reader.sample) "加载字幕失败，请重新构建样本。\n" + e.message
                else "无法读取视频，请检查链接或网络后重试。"
        }
    }
    MaterialTheme(colorScheme = lightColorScheme(primary = blue, onSurface = ink, surface = Color.White)) {
        CompositionLocalProvider(LocalTextStyle provides TextStyle(fontFamily = font, fontSize = 15.sp, lineHeight = 24.sp, color = ink)) {
            // SwiftUI 导航容器已为状态栏和返回按钮留出空间。
            Box(Modifier.fillMaxSize().background(Color.White).imePadding(), contentAlignment = Alignment.Center) {
                val clip = video
                if (clip == null) {
                    Column(Modifier.padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(error ?: "正在读取字幕…", Modifier.testTag("loading"))
                        if (error != null) TextButton(onClick = { attempt++ }) { Text("重试") }
                    }
                } else {
                    Workspace(reader, clip, logo, share, reading, export)
                }
            }
        }
    }
}

private enum class Page(val tag: String, val label: String) {
    Captions("reader-tab", "字幕"), Summary("summary-tab", "总结"), Chat("chat-tab", "对话")
}

@Composable
private fun Workspace(
    reader: Reader, video: Video, logo: ImageBitmap, share: ((String) -> Unit)?, reading: ReadingState?,
    export: (suspend (Transcript, String) -> Unit)?
) {
    var language by remember { mutableIntStateOf(0) }
    val tracks = remember(video) { video.tracks.toMutableStateList() }
    var loading by remember { mutableStateOf(false) }
    var exporting by remember { mutableStateOf(false) }
    var exportFailed by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    val track = tracks[language]
    val search = remember(track) { TextFieldState() }
    val query = search.text.toString()
    val shown = remember(track,query) { track.cues.matching(query) }
    var selection by remember(track, query) { mutableStateOf(emptySet<Int>()) }
    val notes = reading?.notes(track)
    var selected by remember(track,query) {
        mutableIntStateOf(if (query.isEmpty()) reading?.selected(track) ?: 0 else shown.firstOrNull()?.index ?: 0)
    }
    val scope = rememberCoroutineScope()
    val chats = remember(video, reader) { mutableMapOf<String, ChatState>() }
    val chat = chats.getOrPut(track.code) { ChatState(reader, scope, track, notes) }
    val list = key(track,query) { rememberLazyListState(if (query.isEmpty()) selected else 0) }
    val focus = LocalFocusManager.current
    var page by remember { mutableStateOf(if (reader.sample) Page.Captions else Page.Chat) }
    var jumpTo by remember(track) { mutableStateOf<Int?>(null) }
    LaunchedEffect(jumpTo, list) {
        val index = jumpTo ?: return@LaunchedEffect
        if (query.isEmpty()) {
            selected = index
            list.scrollToItem(index)
            jumpTo = null
        }
    }

    suspend fun switchTrack(index: Int) {
        val next = tracks[index]
        failed = false
        loading = true
        try {
            if (next.cues.isEmpty()) tracks[index] = next.copy(cues = reader.loadTrack(next.code))
            language = index
            reading?.activate(tracks[index])
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        } finally {
            loading = false
        }
    }

    LaunchedEffect(reading) {
        val index = tracks.indexOfFirst { it.code == reading?.preferred }
        if (index >= 0) switchTrack(index)
        else if (reading?.preferred != null) failed = true
    }

    BoxWithConstraints(Modifier.fillMaxSize().testTag("workspace")) {
        val compact = maxWidth < 820.dp || !reader.sample
        Column(Modifier.fillMaxSize()) {
            ReaderHeader(video.title, logo, compact, reader.sample)
            if (notes?.failed == true) Text("本机阅读记录读写失败，请检查存储空间。", color = MaterialTheme.colorScheme.error)
            if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (failed) Text("这条字幕加载失败，请重新选择。", color = muted)
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                val tabs = if (compact) Page.entries else listOf(Page.Summary, Page.Chat)
                tabs.forEach { tab ->
                    val active = tab == page || (!compact && page == Page.Captions && tab == Page.Chat)
                    val running = (tab == Page.Chat && chat.busy) || (tab == Page.Summary && chat.summarizing)
                    Column(Modifier.weight(1f).testTag(tab.tag)
                        .clickable(role = Role.Tab) {
                            focus.clearFocus()
                            selection = emptySet()
                            page = tab
                        },
                        horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(tab.label + if (running) "…" else "", Modifier.padding(vertical = 10.dp),
                            fontWeight = FontWeight.SemiBold, color = if (active) blue else muted)
                        Box(Modifier.height(3.dp).width(44.dp).background(if (active) blue else Color.Transparent,radius))
                    }
                }
            }
            HorizontalDivider(color = stroke)
            Row(Modifier.weight(1f)) {
                if (!compact || page == Page.Captions) {
                    Column(Modifier.weight(0.56f).fillMaxHeight().padding(horizontal = if (compact) 16.dp else 24.dp)) {
                        TrackSelector(video, track, compact, enabled = !chat.generating && !loading && !exporting) { index ->
                            exportFailed = false
                            scope.launch(start = CoroutineStart.UNDISPATCHED) { switchTrack(index) }
                        }
                        if (selection.isNotEmpty()) {
                            val quote = remember(selection, track) { track.quote(selection) }
                            FlowRow(itemVerticalAlignment = Alignment.CenterVertically) {
                                Text("已选 ${selection.size} 段", Modifier.testTag("quote-count"))
                                TextButton(onClick = { selection = emptySet() }) { Text("取消") }
                                if (quote != null) SpeechButton("quote", quote.text)
                                if (share != null && quote != null) {
                                    TextButton(modifier = Modifier.testTag("share-quote"), onClick = {
                                        share(quote.share(video))
                                    }) { Text("分享选段") }
                                }
                                if (quote != null) {
                                    TextButton(enabled = !chat.generating && reader.configured,
                                        modifier = Modifier.testTag("ask-quote"), onClick = {
                                            val draft = chat.draft
                                            draft.setTextAndPlaceCursorAtEnd(quote.draft() + "\n" + draft.text)
                                            selected = selection.min()
                                            list.requestScrollToItem(shown.indexOfFirst { it.index == selected })
                                            reading?.select(track, selected)
                                            selection = emptySet()
                                            page = Page.Chat
                                        }) { Text("引用提问") }
                                }
                            }
                        } else Row(verticalAlignment = Alignment.CenterVertically) {
                            Search(search, shown.size, Modifier.weight(1f))
                            if (export != null) {
                                var expanded by remember { mutableStateOf(false) }
                                Box {
                                    TextButton(enabled = !chat.generating && !loading && !exporting,
                                        modifier = Modifier.testTag("export"), onClick = {
                                            focus.clearFocus()
                                            expanded = true
                                        }) { Text(if (exporting) "导出中" else "导出") }
                                    DropdownMenu(expanded, onDismissRequest = { expanded = false }) {
                                        for (format in listOf("srt", "vtt", "txt")) {
                                            DropdownMenuItem(text = { Text(format.uppercase()) },
                                                modifier = Modifier.testTag("export-" + format), onClick = {
                                                    expanded = false
                                                    exportFailed = false
                                                    exporting = true
                                                    scope.launch {
                                                        try {
                                                            export(track, format)
                                                        } catch (e: CancellationException) {
                                                            throw e
                                                        } catch (_: Exception) {
                                                            exportFailed = true
                                                        } finally {
                                                            exporting = false
                                                        }
                                                    }
                                                })
                                        }
                                    }
                                }
                            }
                            if (share != null && track.cues.any { it.text.isNotBlank() }) {
                                Spacer(Modifier.width(10.dp))
                                Text("发给 AI", Modifier.testTag("share").clip(radius).background(tint)
                                    .clickable(enabled = !exporting && !loading, role = Role.Button) {
                                        focus.clearFocus()
                                        share(video.summaryText(track))
                                    }.padding(horizontal = 12.dp, vertical = 10.dp),
                                    color = blue, fontWeight = FontWeight.Medium, fontSize = 14.sp)
                            }
                        }
                        if (exportFailed) Text("导出字幕失败，请重试。", color = MaterialTheme.colorScheme.error)
                        if (shown.isEmpty()) {
                            Text("没有匹配的字幕，试试其他关键词。",Modifier.padding(top = 24.dp),color = muted)
                        }
                        CueList(shown, selected, query.trim(), list, Modifier.weight(1f), notes, selection, toggle = {
                            focus.clearFocus()
                            selection = if (it in selection) selection - it else selection + it
                        }) {
                            selected = it
                            reading?.select(track, it)
                            focus.clearFocus()
                        }
                    }
                }
                if (!compact) VerticalDivider(color = stroke)
                if (!loading && page == Page.Summary) {
                    key(track) {
                        chat.Summary(Modifier.weight(0.44f), jump = { chapter ->
                            val index = track.chapterIndex(chapter.seconds, chapter.end)
                            reading?.select(track, index)
                            search.clearText()
                            jumpTo = index
                            if (compact) page = Page.Captions
                        }, followUp = { question ->
                            page = Page.Chat
                            chat.ask(question, selected)
                        })
                    }
                } else if (!loading && (!compact || page == Page.Chat)) {
                    chat.Chat(selected, compact, Modifier.weight(0.44f))
                }
            }
        }
    }
}

@Composable
private fun ReaderHeader(title: String, logo: ImageBitmap, compact: Boolean, sample: Boolean) {
    Row(Modifier.fillMaxWidth().height(if (compact) 56.dp else 70.dp)
        .padding(horizontal = if (compact) 16.dp else 26.dp),verticalAlignment = Alignment.CenterVertically) {
        Image(logo,null,Modifier.size(if (compact) 32.dp else 38.dp))
        Spacer(Modifier.width(8.dp))
        if (!compact) {
            Text("BiliScript",fontSize = 20.sp,fontWeight = FontWeight.Bold)
            Spacer(Modifier.width(24.dp))
            Box(Modifier.width(1.dp).height(20.dp).background(stroke))
            Spacer(Modifier.width(24.dp))
        }
        Text(title,Modifier.weight(1f),maxLines = 1,overflow = TextOverflow.Ellipsis,fontWeight = FontWeight.Medium)
        if (sample) {
            Box(Modifier.size(7.dp).background(Color(0xff239267),CircleShape))
            Text(if (compact) "离线样本" else "QuickJS 运行中",Modifier.padding(start = 8.dp),color = muted,fontSize = 13.sp)
        }
    }
}

@Composable
private fun TrackSelector(video: Video, track: Transcript, compact: Boolean, enabled: Boolean, select: (Int) -> Unit) {
    Row(Modifier.height(if (compact) 68.dp else 76.dp).fillMaxWidth(),verticalAlignment = Alignment.CenterVertically) {
        if (!compact) {
            Text("字幕",fontSize = 19.sp,fontWeight = FontWeight.Bold)
            Spacer(Modifier.width(12.dp))
        }
        Text(track.cues.size.toString() + " 段  ·  " + clock(video.duration),
            Modifier.weight(1f).testTag("count"),color = muted,fontSize = 13.sp,style = LocalTextStyle.current.merge(numbers))
        Row(Modifier.widthIn(max = if (compact) 200.dp else 360.dp)
            .background(shade,radius).horizontalScroll(rememberScrollState()).padding(3.dp)) {
            video.tracks.forEachIndexed { index,item ->
                val active = track.code == item.code
                Text(item.label,
                    Modifier.testTag(item.code).clip(RoundedCornerShape(8.dp))
                        .background(if (active) Color.White else Color.Transparent)
                        .clickable(enabled = enabled,role = Role.Tab) { select(index) }
                        .padding(horizontal = 14.dp,vertical = if (compact) 10.dp else 5.dp),
                    color = if (active) blue else muted,fontSize = 14.sp,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
            }
        }
    }
}

@Composable
private fun CueList(
    shown: List<IndexedValue<Cue>>, selected: Int, query: String, list: LazyListState,
    modifier: Modifier, notes: TrackNotes?, selection: Set<Int>, toggle: (Int) -> Unit, select: (Int) -> Unit
) {
    LazyColumn(modifier.testTag("subtitles"),state = list,
        contentPadding = PaddingValues(vertical = 14.dp),verticalArrangement = Arrangement.spacedBy(3.dp)) {
        items(shown,key = { it.index }) { (index,cue) ->
            val active = if (selection.isEmpty()) selected == index else index in selection
            Row(Modifier.fillMaxWidth().testTag("cue-" + index).clip(radius)
                .background(if (active) tint else Color.White)
                .combinedClickable(
                    onLongClickLabel = "选择字幕",
                    onLongClick = { toggle(index) },
                    onClick = { if (selection.isEmpty()) select(index) else toggle(index) }
                ).padding(horizontal = 14.dp,vertical = 13.dp)) {
                Text(clock(cue.start),Modifier.width(61.dp),color = if (active) blue else muted,
                    fontSize = 14.sp,style = LocalTextStyle.current.merge(numbers),fontWeight = FontWeight.Medium)
                Text(highlight(cue.text,query),Modifier.weight(1f),lineHeight = 25.sp)
                if (notes != null) {
                    val marked = cue.start in notes.marks
                    Text(if (marked) "★" else "☆", Modifier.testTag("mark-" + index)
                        .clickable(role = Role.Button, onClickLabel = if (marked) "取消标记" else "标记字幕") {
                            notes.toggle(cue)
                        }.padding(horizontal = 8.dp), color = if (marked) blue else muted, fontSize = 21.sp)
                }
            }
        }
    }
}

@Composable
private fun highlight(text: String, query: String) = remember(text,query) {
    if (query.isEmpty()) return@remember AnnotatedString(text)
    buildAnnotatedString {
        append(text)
        var offset = 0
        while (offset < text.length) {
            val match = text.indexOf(query,offset,ignoreCase = true)
            if (match < 0) break
            offset = match + query.length
            addStyle(SpanStyle(background = Color(0xffffe49c),color = ink,fontWeight = FontWeight.SemiBold),match,offset)
        }
    }
}

@Composable
private fun Search(search: TextFieldState, count: Int, modifier: Modifier) {
    Row(modifier.height(44.dp).background(shade,radius).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Canvas(Modifier.size(18.dp)) {
            drawCircle(muted,radius = size.width * .33f,center = Offset(size.width * .4f,size.height * .4f),
                style = Stroke(1.6.dp.toPx()))
            drawLine(muted,Offset(size.width * .65f,size.height * .65f),Offset(size.width * .93f,size.height * .93f),
                strokeWidth = 1.7.dp.toPx(),cap = StrokeCap.Round)
        }
        Input(search,"搜索字幕",Modifier.weight(1f).testTag("search"))
        if (search.text.isNotEmpty()) {
            Text(count.toString() + " 段匹配",Modifier.testTag("matches"),color = muted,fontSize = 13.sp)
            Text("清除",Modifier.clickable(role = Role.Button) { search.clearText() }.padding(vertical = 6.dp),color = blue,fontSize = 13.sp)
        }
    }
}

@Composable
internal fun Input(state: TextFieldState, hint: String, modifier: Modifier, send: (() -> Unit)? = null) {
    BasicTextField(state,modifier.onPreviewKeyEvent {
        if (send != null && it.key == Key.Enter && it.type == KeyEventType.KeyDown && !it.isShiftPressed) {
            send()
            true
        } else false
    },textStyle = LocalTextStyle.current,cursorBrush = SolidColor(blue),
        lineLimits = if (send == null) TextFieldLineLimits.SingleLine else TextFieldLineLimits.MultiLine(maxHeightInLines = 4),
        decorator = { field ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (state.text.isEmpty()) Text(hint,color = muted, maxLines = 1,overflow = TextOverflow.Ellipsis)
                field()
            }
        })
}
