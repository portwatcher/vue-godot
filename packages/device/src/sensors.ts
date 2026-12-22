import { Input } from 'godot'
import { isMotionSensorsAdapter } from './adapterGuards.js'
import type { MotionSensorKind, MotionSensorValue } from './adapters.js'
import { requireAdapter } from './utils/adapterAccess.js'

export type { MotionSensorKind, MotionSensorValue } from './adapters.js'

export interface GodotVector3Data {
  x: number
  y: number
  z: number
}

export interface GodotDeviceMotionData {
  acceleration: GodotVector3Data
  accelerationIncludingGravity: GodotVector3Data
  rotationRate: {
    alpha: number
    beta: number
    gamma: number
  }
  interval: number
}

export interface GodotDeviceOrientationData {
  alpha: number | null
  beta: number | null
  gamma: number | null
  absolute: boolean
}

export const DEFAULT_DEVICE_SENSOR_INTERVAL_MS = 100

const RAD_TO_DEG = 180 / Math.PI

type GodotSensorMethod = keyof Pick<
  typeof Input,
  | 'get_accelerometer'
  | 'get_gravity'
  | 'get_gyroscope'
  | 'get_magnetometer'
>

function vectorComponent(vector: unknown, key: keyof GodotVector3Data): number {
  if (typeof vector !== 'object' || vector === null) {
    return 0
  }

  const value = (vector as Record<string, unknown>)[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function toVectorData(vector: unknown): GodotVector3Data {
  return {
    x: vectorComponent(vector, 'x'),
    y: vectorComponent(vector, 'y'),
    z: vectorComponent(vector, 'z'),
  }
}

function zeroVector(): GodotVector3Data {
  return { x: 0, y: 0, z: 0 }
}

function readSensor(method: GodotSensorMethod): GodotVector3Data {
  try {
    return toVectorData(Input[method]())
  } catch {
    return zeroVector()
  }
}

function addVectors(
  first: GodotVector3Data,
  second: GodotVector3Data,
): GodotVector3Data {
  return {
    x: first.x + second.x,
    y: first.y + second.y,
    z: first.z + second.z,
  }
}

function vectorMagnitude(vector: GodotVector3Data): number {
  return Math.sqrt(vector.x ** 2 + vector.y ** 2 + vector.z ** 2)
}

function radiansToDegrees(value: number): number {
  return value * RAD_TO_DEG
}

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function readAccelerometer(): GodotVector3Data {
  return readSensor('get_accelerometer')
}

export function readGravity(): GodotVector3Data {
  return readSensor('get_gravity')
}

export function readGyroscope(): GodotVector3Data {
  return readSensor('get_gyroscope')
}

export function readMagnetometer(): GodotVector3Data {
  return readSensor('get_magnetometer')
}

export function readDeviceMotion(
  interval = DEFAULT_DEVICE_SENSOR_INTERVAL_MS,
): GodotDeviceMotionData {
  const acceleration = readAccelerometer()
  const gravity = readGravity()
  const gyroscope = readGyroscope()

  return {
    acceleration,
    accelerationIncludingGravity: addVectors(acceleration, gravity),
    rotationRate: {
      alpha: radiansToDegrees(gyroscope.z),
      beta: radiansToDegrees(gyroscope.x),
      gamma: radiansToDegrees(gyroscope.y),
    },
    interval,
  }
}

/**
 * The orientation as the web's `deviceorientation` event gives it. While a
 * `rotation-vector` sensor runs it comes from there; else it is estimated from
 * gravity and the magnetometer.
 */
export function readDeviceOrientation(): GodotDeviceOrientationData {
  const rotation = running.get('rotation-vector')?.read()
  if (rotation && rotation.timestamp > 0) return orientationOf(rotation)
  const gravity = readGravity()
  const magnetometer = readMagnetometer()
  const hasGravity = vectorMagnitude(gravity) > 0
  const hasMagnetometer = vectorMagnitude(magnetometer) > 0

  return {
    alpha: hasMagnetometer
      ? normalizeDegrees(
          radiansToDegrees(Math.atan2(magnetometer.y, magnetometer.x)),
        )
      : null,
    beta: hasGravity
      ? clamp(
          radiansToDegrees(
            Math.atan2(-gravity.x, Math.sqrt(gravity.y ** 2 + gravity.z ** 2)),
          ),
          -180,
          180,
        )
      : null,
    gamma: hasGravity
      ? clamp(radiansToDegrees(Math.atan2(gravity.y, gravity.z)), -90, 90)
      : null,
    absolute: hasMagnetometer,
  }
}

export interface MotionSensor {
  /** The newest value; read it once per frame. */
  read(): MotionSensorValue
  stop(): void
}

const running = new Map<MotionSensorKind, MotionSensor>()

/**
 * Start a motion sensor. It uses power: stop it when nothing shows it. It
 * rests while the app is in the background. A second start of the same kind
 * replaces the first one. Returns null when the device does not have it.
 */
export async function startSensor(
  kind: MotionSensorKind,
  options: { hz?: number } = {},
): Promise<MotionSensor | null> {
  const adapter = await requireAdapter('sensors', isMotionSensorsAdapter)
  const hz = clamp(Math.round(options.hz ?? 60), 1, 200)
  if (!adapter.startSensor(kind, hz)) return null
  const sensor: MotionSensor = {
    read: () => adapter.readSensor(kind),
    stop() {
      if (running.get(kind) !== sensor) return
      running.delete(kind)
      adapter.stopSensor(kind)
    },
  }
  running.set(kind, sensor)
  return sensor
}

/** Angles of the W3C DeviceOrientation specification (Z-X'-Y'') from a quaternion. */
export function orientationOf(
  rotation: Pick<MotionSensorValue, 'x' | 'y' | 'z' | 'w'>,
): GodotDeviceOrientationData {
  const { x, y, z, w } = rotation
  // The needed parts of the rotation matrix, device to world.
  const m11 = 1 - 2 * (y * y + z * z)
  const m12 = 2 * (x * y - z * w)
  const m21 = 2 * (x * y + z * w)
  const m22 = 1 - 2 * (x * x + z * z)
  const m31 = 2 * (x * z - y * w)
  const m32 = clamp(2 * (y * z + x * w), -1, 1)
  const m33 = 1 - 2 * (x * x + y * y)
  let alpha: number
  let beta = Math.asin(m32)
  let gamma: number
  if (Math.abs(m31) < 1e-9 && Math.abs(m33) < 1e-9) {
    // The screen's top points straight up or down: alpha takes the whole turn.
    alpha = Math.atan2(m21, m11)
    gamma = 0
  } else if (m33 > 0 || (m33 === 0 && m31 > 0)) {
    alpha = Math.atan2(-m12, m22)
    gamma = Math.atan2(-m31, m33)
  } else {
    alpha = Math.atan2(m12, -m22)
    beta = -beta + (beta <= 0 ? -Math.PI : Math.PI)
    gamma = Math.atan2(m31, -m33)
  }
  return {
    alpha: normalizeDegrees(radiansToDegrees(alpha)),
    beta: radiansToDegrees(beta),
    gamma: radiansToDegrees(gamma),
    absolute: false,
  }
}
