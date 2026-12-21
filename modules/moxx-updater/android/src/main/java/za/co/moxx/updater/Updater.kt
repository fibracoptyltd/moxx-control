package za.co.moxx.updater

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

class UpdateFileProvider : FileProvider()

/** One-tap update: reads the update list, downloads the new MOXX Control, checks it, then Android shows "Update". */
object Updater {
  private const val HOME = "https://github.com/fibracoptyltd/moxx-control/releases/"
  @Volatile var state = "idle" // idle, downloading, ready, need_permission, installing, failed
  @Volatile var progress = 0
  @Volatile var error = ""
  @Volatile var version = ""

  private fun apk(ctx: Context) = File(File(ctx.cacheDir, "update").apply { mkdirs() }, "moxx.apk")

  private fun open(u: String): HttpURLConnection {
    var url = u
    for (i in 0 until 6) {
      val c = URL(url).openConnection() as HttpURLConnection
      c.connectTimeout = 20000
      c.readTimeout = 60000
      c.useCaches = false
      c.instanceFollowRedirects = false
      val code = c.responseCode
      if (code in 300..399) {
        val next = c.getHeaderField("Location") ?: throw Exception("download moved")
        if (!next.startsWith("https://")) throw Exception("download not secure")
        url = next
        continue
      }
      if (code != 200) throw Exception("download stopped ($code)")
      return c
    }
    throw Exception("too many redirects")
  }

  @Synchronized
  fun start(ctx: Context, list: String) {
    if (state == "downloading") return
    state = "downloading"; progress = 0; error = ""
    val app = ctx.applicationContext
    thread(name = "moxx-update") {
      try {
        if (!list.startsWith(HOME)) throw Exception("wrong update list")
        val m = JSONObject(open(list).inputStream.bufferedReader().readText())
        version = m.optString("version")
        val file = m.getString("apk")
        if (!file.startsWith(HOME)) throw Exception("wrong download")
        val want = m.optString("sha256").lowercase()
        val c = open(file)
        val total = c.contentLengthLong
        val out = apk(app)
        val md = MessageDigest.getInstance("SHA-256")
        var got = 0L
        c.inputStream.use { ins ->
          FileOutputStream(out).use { fo ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = ins.read(buf)
              if (n < 0) break
              fo.write(buf, 0, n)
              md.update(buf, 0, n)
              got += n
              if (total > 0) progress = ((got * 100) / total).toInt()
            }
          }
        }
        val sum = md.digest().joinToString("") { "%02x".format(it) }
        if (want.isNotEmpty() && want != sum) {
          out.delete()
          throw Exception("the download was damaged, please try again")
        }
        progress = 100
        state = "ready"
        install(app)
      } catch (e: Exception) {
        error = e.message ?: "no signal"
        state = "failed"
      }
    }
  }

  fun install(ctx: Context): String {
    val f = apk(ctx)
    if (!f.exists()) { state = "idle"; return "missing" }
    if (Build.VERSION.SDK_INT >= 26 && !ctx.packageManager.canRequestPackageInstalls()) {
      state = "need_permission"
      ctx.startActivity(
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + ctx.packageName))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
      return "need_permission"
    }
    val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".moxxupdate", f)
    ctx.startActivity(
      Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    )
    state = "installing"
    return "installing"
  }
}
