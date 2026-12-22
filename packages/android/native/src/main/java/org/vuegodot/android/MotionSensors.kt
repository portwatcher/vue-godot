package org.vuegodot.android

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager

/** The latest value of each running sensor; JavaScript reads it when it draws. Off while the app is paused. */
internal class MotionSensors(context: Context) {
    private class Running(val sensor: Sensor, val periodUs: Int) : SensorEventListener {
        @Volatile var latest: Map<String, Any> = emptyMap()

        override fun onSensorChanged(event: SensorEvent) {
            latest = mapOf(
                "x" to event.values[0].toDouble(),
                "y" to event.values[1].toDouble(),
                "z" to event.values[2].toDouble(),
                "w" to (event.values.getOrNull(3)?.toDouble() ?: 0.0),
                "timestamp" to event.timestamp / 1e6,
            )
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
    }

    private val manager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val running = HashMap<String, Running>()

    /** False when the phone does not have the sensor. */
    @Synchronized
    fun start(kind: String, hz: Int): Boolean {
        val type = when (kind) {
            "gyroscope" -> Sensor.TYPE_GYROSCOPE
            "rotation-vector" -> Sensor.TYPE_GAME_ROTATION_VECTOR
            else -> return false
        }
        val sensor = manager.getDefaultSensor(type) ?: return false
        stop(kind)
        // Faster than 200 Hz would need a permission.
        val entry = Running(sensor, 1_000_000 / hz.coerceIn(1, 200))
        running[kind] = entry
        return manager.registerListener(entry, sensor, entry.periodUs)
    }

    @Synchronized
    fun stop(kind: String) {
        running.remove(kind)?.let(manager::unregisterListener)
    }

    @Synchronized
    fun read(kind: String): Map<String, Any> = running[kind]?.latest.orEmpty()

    @Synchronized
    fun pause() = running.values.forEach(manager::unregisterListener)

    @Synchronized
    fun resume() = running.values.forEach { manager.registerListener(it, it.sensor, it.periodUs) }
}
