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
internal fun ReaderApp(reader: Reader, font: FontFamily, logo: ImageBitmap, share: ((String) -> Unit)? = null) {
    var video by remember { mutableStateOf<Video?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(reader) {
        try {
            video = reader.open()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message ?: e.toString()
        }
    }
    MaterialTheme(colorScheme = lightColorScheme(primary = blue, onSurface = ink, surface = Color.White)) {
        CompositionLocalProvider(LocalTextStyle provides TextStyle(fontFamily = font, fontSize = 15.sp, lineHeight = 24.sp, color = ink)) {
            Box(Modifier.fillMaxSize().background(Color.White).safeDrawingPadding(),contentAlignment = Alignment.Center) {
                val clip = video
                if (clip == null) {
                    Text(error?.let { "加载字幕失败，请重新构建样本。\n" + it } ?: "正在读取字幕…",
                        Modifier.padding(32.dp).testTag("loading"))
                } else {
                    Workspace(reader, clip, logo, share)
                }
            }
        }
    }
}

@Composable
private fun Workspace(reader: Reader, video: Video, logo: ImageBitmap, share: ((String) -> Unit)?) {
    var language by remember { mutableIntStateOf(0) }
    val track = video.tracks[language]
    val search = remember(track) { TextFieldState() }
    val query = search.text.toString()
    val shown = remember(track,query) { track.cues.matching(query) }
    var selected by remember(track,query) { mutableIntStateOf(shown.firstOrNull()?.index ?: 0) }
    val scope = rememberCoroutineScope()
    val chats = remember(video, reader) { video.tracks.map { ChatState(reader,scope,it) } }
    val chat = chats[language]
    val list = key(track,query) { rememberLazyListState() }
    val focus = LocalFocusManager.current
    var showChat by remember { mutableStateOf(false) }

    BoxWithConstraints(Modifier.fillMaxSize().testTag("workspace")) {
        val compact = maxWidth < 820.dp
        Column(Modifier.fillMaxSize()) {
            ReaderHeader(video.title, logo, compact)
            if (compact) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                    listOf("字幕",if (chat.busy) "对话 · 接收中" else "对话").forEachIndexed { i, label ->
                        val active = showChat == (i == 1)
                        Column(Modifier.weight(1f).testTag(if (i == 0) "reader-tab" else "chat-tab")
                            .clickable(role = Role.Tab) { focus.clearFocus(); showChat = i == 1 },
                            horizontalAlignment = Alignment.CenterHorizontally) {
                            Text(label,Modifier.padding(vertical = 10.dp),fontWeight = FontWeight.SemiBold,
                                color = if (active) blue else muted)
                            Box(Modifier.height(3.dp).width(44.dp).background(if (active) blue else Color.Transparent,radius))
                        }
                    }
                }
            }
            HorizontalDivider(color = stroke)
            Row(Modifier.weight(1f)) {
                if (!compact || !showChat) {
                    Column(Modifier.weight(0.56f).fillMaxHeight().padding(horizontal = if (compact) 16.dp else 24.dp)) {
                        TrackSelector(video, track, compact, enabled = !chat.busy) { language = it }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Search(search, shown.size, Modifier.weight(1f))
                            if (share != null && track.cues.any { it.text.isNotBlank() }) {
                                Spacer(Modifier.width(10.dp))
                                Text("发给 AI", Modifier.testTag("share").clip(radius).background(tint)
                                    .clickable(role = Role.Button) {
                                        focus.clearFocus()
                                        share(video.summaryText(track))
                                    }.padding(horizontal = 12.dp, vertical = 10.dp),
                                    color = blue, fontWeight = FontWeight.Medium, fontSize = 14.sp)
                            }
                        }
                        if (shown.isEmpty()) {
                            Text("没有匹配的字幕，试试其他关键词。",Modifier.padding(top = 24.dp),color = muted)
                        }
                        CueList(shown, selected, query.trim(), list, Modifier.weight(1f)) {
                            selected = it
                            focus.clearFocus()
                        }
                    }
                }
                if (!compact) VerticalDivider(color = stroke)
                if (!compact || showChat) chat.Chat(selected,compact,Modifier.weight(0.44f))
            }
        }
    }
}

@Composable
private fun ReaderHeader(title: String, logo: ImageBitmap, compact: Boolean) {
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
        Box(Modifier.size(7.dp).background(Color(0xff239267),CircleShape))
        Text(if (compact) "离线样本" else "QuickJS 运行中",Modifier.padding(start = 8.dp),color = muted,fontSize = 13.sp)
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
        Row(Modifier.background(shade,radius).padding(3.dp)) {
            video.tracks.forEachIndexed { index,item ->
                val active = track == item
                Text(if (item.code == "zh") "中文" else "English",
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
    modifier: Modifier, select: (Int) -> Unit
) {
    LazyColumn(modifier.testTag("subtitles"),state = list,
        contentPadding = PaddingValues(vertical = 14.dp),verticalArrangement = Arrangement.spacedBy(3.dp)) {
        items(shown,key = { it.index }) { (index,cue) ->
            val active = selected == index
            Row(Modifier.fillMaxWidth().testTag("cue-" + index).clip(radius)
                .background(if (active) tint else Color.White)
                .clickable { select(index) }.padding(horizontal = 14.dp,vertical = 13.dp)) {
                Text(clock(cue.start),Modifier.width(61.dp),color = if (active) blue else muted,
                    fontSize = 14.sp,style = LocalTextStyle.current.merge(numbers),fontWeight = FontWeight.Medium)
                Text(highlight(cue.text,query),lineHeight = 25.sp)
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
    },textStyle = LocalTextStyle.current,cursorBrush = SolidColor(blue),lineLimits = TextFieldLineLimits.SingleLine,
        decorator = { field ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (state.text.isEmpty()) Text(hint,color = muted, maxLines = 1,overflow = TextOverflow.Ellipsis)
                field()
            }
        })
}
