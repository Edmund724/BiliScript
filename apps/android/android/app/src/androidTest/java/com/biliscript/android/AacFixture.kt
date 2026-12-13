package com.biliscript.android

import androidx.test.platform.app.InstrumentationRegistry
import java.nio.ByteBuffer

/*
 * 左声道 1 kHz，右声道 2 kHz 和 12 kHz。AAC 编码延迟占一帧，按整帧裁剪确保时长可核对。
 * 从 androidTest/assets 目录执行以下命令，分别取 rate=44100, frames=138 和 rate=48000, frames=150。
 * ffmpeg -f lavfi -i "aevalsrc='if(lt(t,2.5),0.4*sin(2*PI*1000*t),0)|if(lt(t,2.5),0.4*(sin(2*PI*2000*t)+sin(2*PI*12000*t)),0)':s=$rate" \
 *   -af "atrim=end_sample=$(((frames-1)*1024))" -c:a aac -b:a 128k -cutoff 16000 \
 *   -movflags +dash+skip_trailer -frag_duration 4000000 -f mp4 "aac-$rate.m4s"
 */
internal fun aacFixture(sampleRate: Int = 48_000, seconds: Int = 3): ByteArray {
    val assets = InstrumentationRegistry.getInstrumentation().context.assets
    val source = assets.open("aac-$sampleRate.m4s").use { it.readBytes() }

    // 仅适用于以上命令生成的单片 DASH，扩展 sidx 索引并给每片写入连续的解码时间。
    val boxes = source.toString(Charsets.ISO_8859_1)
    val sidx = boxes.indexOf("sidx") - 4
    val moof = boxes.indexOf("moof") - 4
    val reference = moof - 12
    val duration = ByteBuffer.wrap(source).getInt(reference + 4)
    val count = (seconds * sampleRate + duration - 1) / duration
    if (count == 1) return source

    val sequence = boxes.indexOf("mfhd") + 8 - moof
    val timestamp = boxes.indexOf("tfdt") + 8 - moof
    val track = ByteBuffer.allocate(reference + count * (source.size - reference))
    track.put(source, 0, reference)
    track.putInt(sidx, reference - sidx + count * 12)
    track.putShort(reference - 2, count.toShort())
    repeat(count) { track.put(source, reference, 12) }
    repeat(count) { index ->
        val start = track.position()
        track.put(source, moof, source.size - moof)
        track.putInt(start + sequence, index + 1)
        track.putLong(start + timestamp, index.toLong() * duration)
    }
    return track.array()
}
