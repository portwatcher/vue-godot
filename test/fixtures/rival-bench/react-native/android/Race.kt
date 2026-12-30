// The parts of the app that a new project of React Native does not have: the settings of a run come with the intent, and
// a module writes down what the two threads of a change do.
package org.vuegodot.race.reactnative

import android.os.Bundle
import android.os.Debug
import android.os.Handler
import android.os.Looper
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import com.facebook.react.BaseReactPackage
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider

class MainActivity : ReactActivity() {
  override fun getMainComponentName(): String = "rival"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      object : DefaultReactActivityDelegate(this, mainComponentName) {
        override fun getLaunchOptions() = Bundle().apply { putString("config", intent.getStringExtra("config")) }
      }
}

/** Every message that a thread handles, from its start to its end, and how long the thread really ran. */
private class Turns(private val looper: Looper) {
  private val times = DoubleArray(3 shl 17)
  private var count = 0
  private var start = 0L
  private var used = 0L

  /** The system calls this before and after each message. A frame of the display is one message, with layout and drawing. */
  fun watch(on: Boolean) =
      looper.setMessageLogging(
          if (!on) null
          else { line: String ->
            if (line[0] == '>') {
              start = System.nanoTime()
              used = Debug.threadCpuTimeNanos()
            } else if (start > 0 && count + 3 <= times.size) {
              times[count++] = start / 1e6
              times[count++] = System.nanoTime() / 1e6
              times[count++] = (Debug.threadCpuTimeNanos() - used) / 1e6
            }
          })

  override fun toString() =
      (0 until count step 3).joinToString(",", "[", "]") { "[${times[it]},${times[it + 1]},${times[it + 2]}]" }
}

class RaceModule(context: ReactApplicationContext) : NativeRaceSpec(context) {
  private val main = Handler(Looper.getMainLooper())
  private var threads = emptyList<Turns>()

  override fun getName() = NAME

  override fun now() = System.nanoTime() / 1e6

  override fun watch(on: Boolean): Boolean {
    if (threads.isEmpty()) threads = listOf(Turns(Looper.myLooper()!!), Turns(Looper.getMainLooper()))
    threads.forEach { it.watch(on) }
    return true
  }

  override fun turns() = "{\"script\":${threads[0]},\"main\":${threads[1]}}"

  /** React Native gives the changes to the views at the start of a frame. The second frame starts after that in any case. */
  override fun frame(promise: Promise) {
    main.post {
      val display = Choreographer.getInstance()
      display.postFrameCallback { display.postFrameCallback { main.post { promise.resolve(null) } } }
    }
  }

  override fun views(): Double {
    fun count(view: View): Int = 1 + if (view is ViewGroup) (0 until view.childCount).sumOf { count(view.getChildAt(it)) } else 0
    return reactApplicationContext.currentActivity?.window?.decorView?.let { count(it).toDouble() } ?: 0.0
  }

  companion object {
    const val NAME = "NativeRace"
  }
}

class RacePackage : BaseReactPackage() {
  override fun getModule(name: String, context: ReactApplicationContext): NativeModule? =
      if (name == RaceModule.NAME) RaceModule(context) else null

  override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
    mapOf(RaceModule.NAME to ReactModuleInfo(RaceModule.NAME, RaceModule.NAME, false, false, false, true))
  }
}
