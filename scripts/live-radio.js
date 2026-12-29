// Runs after npm install. Teaches the audio player how to behave with a live station (Wanro, 29 December 2026: the phone kept
// losing the stream and never came back by itself). Changes only expo-audio's AudioPlayer.kt, which is then built from source
// (package.json, expo.autolinking.android.buildFromSource):
// 1. The phone's processor and Wi-Fi stay awake while the radio plays (Android let the Wi-Fi sleep and the station dropped the phone).
// 2. When the stream ends, fails or hangs for 12 seconds, it connects again by itself, again and again until it is back.
// 3. After a pause of more than 15 seconds it starts at live, not at old sound.
const fs = require('fs'), path = require('path');
const file = path.join(__dirname, '../node_modules/expo-audio/android/src/main/java/expo/modules/audio/AudioPlayer.kt');
let s = fs.readFileSync(file, 'utf8');
if (s.includes('MOXX live radio')) process.exit(0);
const put = (from, to) => { if (s.split(from).length !== 2) throw new Error('live-radio.js: expo-audio changed, not found once: ' + from); s = s.replace(from, () => to); };
put('import android.media.audiofx.Visualizer\n', 'import android.media.audiofx.Visualizer\nimport android.os.Handler\nimport android.os.Looper\nimport android.os.PowerManager\nimport android.os.SystemClock\n');
put('    .setHandleAudioBecomingNoisy(true)\n', '    .setHandleAudioBecomingNoisy(true)\n    .setWakeMode(C.WAKE_MODE_NETWORK)\n');
put('  init {\n    installPlayerListeners()\n', `  // MOXX live radio
  private var liveRadio = false
  private var liveTries = 0
  private var livePausedAt = 0L
  private val liveHandler = Handler(Looper.getMainLooper())
  private val liveWake = (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)
    ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "moxx:radio")?.apply { setReferenceCounted(false) }
  private val liveConnect = Runnable {
    if (liveRadio && ref.playWhenReady) {
      ref.stop()
      ref.seekToDefaultPosition()
      ref.prepare()
    }
  }

  private fun liveAgain(wait: Long) {
    if (!liveRadio || !ref.playWhenReady) return
    liveWake?.acquire(60_000L)
    liveHandler.removeCallbacks(liveConnect)
    liveHandler.postDelayed(liveConnect, wait)
  }

  private fun liveBackoff(): Long {
    liveTries += 1
    return if (liveTries <= 1) 300L else minOf(10_000L, 1000L * liveTries)
  }

  private val liveListener = object : Player.Listener {
    override fun onPlaybackStateChanged(playbackState: Int) {
      when (playbackState) {
        Player.STATE_READY -> {
          liveTries = 0
          liveHandler.removeCallbacks(liveConnect)
          if (liveWake?.isHeld == true) liveWake.release()
        }
        Player.STATE_BUFFERING -> liveAgain(12_000L)
        Player.STATE_ENDED -> liveAgain(liveBackoff())
        else -> Unit
      }
    }

    override fun onPlayerError(error: PlaybackException) {
      liveAgain(liveBackoff())
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
      if (!playWhenReady) {
        livePausedAt = SystemClock.elapsedRealtime()
        liveHandler.removeCallbacks(liveConnect)
        if (liveWake?.isHeld == true) liveWake.release()
      } else if (liveRadio) {
        val idle = ref.playbackState == Player.STATE_IDLE || ref.playbackState == Player.STATE_ENDED
        if (idle || (livePausedAt > 0 && SystemClock.elapsedRealtime() - livePausedAt > 15_000L)) liveAgain(0L)
        livePausedAt = 0L
      }
    }
  }

  init {
    ref.addListener(liveListener)
    installPlayerListeners()
`);
put('    previousPlaybackState = Player.STATE_IDLE\n    ref.setMediaSource(source)\n', `    previousPlaybackState = Player.STATE_IDLE
    liveHandler.removeCallbacks(liveConnect)
    liveTries = 0
    livePausedAt = 0L
    liveRadio = source.mediaItem.localConfiguration?.uri?.path == "/stream"
    ref.setMediaSource(source)
`);
put('  fun clearMediaSource() {\n', '  fun clearMediaSource() {\n    liveRadio = false\n    liveHandler.removeCallbacks(liveConnect)\n    if (liveWake?.isHeld == true) liveWake.release()\n');
fs.writeFileSync(file, s);
console.log('live-radio.js: expo-audio is ready for live radio');
