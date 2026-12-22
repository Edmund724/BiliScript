-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable
-keepattributes RuntimeVisibleAnnotations,AnnotationDefault

# ONNX Runtime JNI looks up Java types and members by name.
-keep class ai.onnxruntime.** { *; }

# QuickJS JNI runtime and native-to-JVM binding callbacks
-keep class com.dokar.quickjs.QuickJs { *; }
-keep class com.dokar.quickjs.QuickJsException { *; }
-keep class com.dokar.quickjs.binding.** { *; }
-keep class com.dokar.quickjs.converter.** { *; }
-keep class kotlin.UByteArray { *; }
-keepclasseswithmembernames,includedescriptorclasses class * {
    native <methods>;
}

# Offline rich-media WebView JS bridge
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class com.biliscript.android.ui.richmedia.RichMediaSandboxEngine$SandboxJsBridge {
    <methods>;
}

# Jetpack Compose Navigation type-safe routes & kotlinx.serialization models
-keep,includedescriptorclasses class com.biliscript.android.ui.navigation.** { *; }
-keep,includedescriptorclasses class com.biliscript.android.**$$serializer { *; }
-keepclassmembers class com.biliscript.android.** {
    *** Companion;
}
-keepclasseswithmembers class com.biliscript.android.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep class kotlin.Metadata { *; }
