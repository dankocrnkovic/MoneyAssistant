package hr.money.app

import android.app.Activity
import android.net.Uri
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.Text
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import java.io.File

@InvokeArg
class OcrArgs {
  lateinit var path: String
}

/**
 * Text of a bill or receipt photo with ML Kit Text Recognition (Latin script, the model is in
 * the APK, nothing leaves the phone); the Android counterpart of the Windows and macOS OCR in
 * src-tauri/src/ocr.rs. Lines come back top to bottom, words of one printed line joined, like
 * the desktop OCR, so the same parsers read them.
 */
@TauriPlugin
class OcrPlugin(private val activity: Activity) : Plugin(activity) {
  private val recognizer by lazy { TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS) }

  @Command
  fun recognize(invoke: Invoke) {
    val args = invoke.parseArgs(OcrArgs::class.java)
    val image = try {
      // Upright as the camera meant it (EXIF orientation).
      InputImage.fromFilePath(activity, Uri.fromFile(File(args.path)))
    } catch (e: Exception) {
      invoke.reject("Slika se ne može otvoriti.")
      return
    }
    recognizer.process(image)
      .addOnSuccessListener { text -> invoke.resolve(JSObject().put("text", lines(text))) }
      .addOnFailureListener { e -> invoke.reject("Prepoznavanje teksta nije uspjelo: ${e.message}") }
  }

  /** ML Kit's lines grouped into printed rows (by vertical overlap), left to right. */
  private fun lines(text: Text): String {
    val all = text.textBlocks.flatMap { it.lines }.filter { it.boundingBox != null && it.text.isNotBlank() }
      .sortedBy { it.boundingBox!!.centerY() }
    val rows = mutableListOf<MutableList<Text.Line>>()
    for (line in all) {
      val box = line.boundingBox!!
      val row = rows.lastOrNull()
      val last = row?.last()?.boundingBox
      // Same row when the centres are closer than half the taller line's height.
      if (row != null && last != null &&
        kotlin.math.abs(box.centerY() - last.centerY()) < maxOf(box.height(), last.height()) / 2) {
        row.add(line)
      } else {
        rows.add(mutableListOf(line))
      }
    }
    return rows.joinToString("\n") { row -> row.sortedBy { it.boundingBox!!.left }.joinToString(" ") { it.text } }
  }
}
