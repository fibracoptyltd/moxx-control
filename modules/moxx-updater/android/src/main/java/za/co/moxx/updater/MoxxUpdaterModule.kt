package za.co.moxx.updater

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class MoxxUpdaterModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MoxxUpdater")

    Function("start") { list: String ->
      val ctx = appContext.reactContext ?: return@Function null
      Updater.start(ctx, list)
      null
    }

    Function("status") {
      mapOf("state" to Updater.state, "progress" to Updater.progress, "error" to Updater.error, "version" to Updater.version)
    }

    Function("install") {
      val ctx = appContext.currentActivity ?: appContext.reactContext ?: return@Function "missing"
      try { Updater.install(ctx) } catch (e: Exception) { "failed" }
    }
  }
}
