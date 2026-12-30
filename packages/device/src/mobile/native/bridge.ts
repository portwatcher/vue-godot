// Typed access to the singleton of a phone's native add-on (vuegodot_android,
// vuegodot_ios). Both have the same methods, signals and events. This file is
// the only place that touches it.
//
// The methods and signals of an Android plugin are not members of its
// JavaScript object, so everything goes through call() and connect().
import { Callable, Engine, OS } from 'godot'
import type { PackedByteArray } from 'godot'
import {
  readBoolean,
  readField,
  readNumber,
  readString,
} from '../../native.js'
import type {
  AppState,
  AppStateEvent,
  AudioFocusState,
  AudioOutput,
  AudioRoute,
  DevicePermissionState,
  HapticKind,
  InsetEdges,
  MotionSensorKind,
  MotionSensorValue,
  NativeCallable,
  NetworkState,
  NotificationChannel,
  PickedFile,
  NativeWindowInsets,
  SaveFileRequest,
  SecureStorageOperation,
} from '../../index.js'
import type { MicrophoneDescription } from '../../microphoneStream.js'

interface MobileSingleton {
  call(method: string, ...args: ReadonlyArray<string | number | boolean>): unknown
  connect(signal: string, callable: NativeCallable): unknown
  disconnect(signal: string, callable: NativeCallable): unknown
}

/** One thing that happened on the native side; `data` is a Dictionary. */
export interface NativeEvent {
  type: string
  data: unknown
}

export interface NativeEventBatch {
  events: NativeEvent[]
  /** Events lost because JavaScript did not take them in time. */
  dropped: number
}

export type NativeSecureStorageReply =
  | { ok: true; value: string | null }
  | { ok: false; reason: string; error: string }

/** Read a Godot Array (or a JavaScript one, in tests). */
function readList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  const list = value as { size?: () => unknown; get_indexed?: (index: number) => unknown; get?: (index: number) => unknown } | null
  if (!list || typeof list.size !== 'function') return []
  const read = list.get_indexed ?? list.get
  if (typeof read !== 'function') return []
  return Array.from({ length: Number(list.size()) }, (_, index) => read.call(list, index))
}

/** One of the known words, else the fallback. */
function word<TWord extends string>(value: unknown, words: readonly TWord[], fallback: TWord): TWord {
  return words.find((entry) => entry === value) ?? fallback
}

const OUTPUTS: readonly AudioOutput[] = ['speaker', 'earpiece', 'wired', 'bluetooth', 'other']
const NETWORKS: ReadonlyArray<NetworkState['type']> = ['wifi', 'cellular', 'ethernet', 'other', 'none']
const FOCUS_STATES: readonly AudioFocusState[] = ['gained', 'duck', 'paused', 'lost']
const APP_STATES: readonly AppState[] = ['active', 'inactive', 'background']
const PERMISSION_STATES: readonly DevicePermissionState[] = ['granted', 'denied', 'prompt', 'unknown']

/** What the capture thread does with a block. */
export interface NativeMicrophoneOutputs {
  /** Keep it for takeMicrophoneBlocks(). */
  blocks: boolean
  /** Emit the signal `microphone_block`. */
  signal: boolean
  /** Send a `microphone-level` event. */
  levels: boolean
  muted: boolean
}

export interface NativeMicrophoneBlock {
  pcm16: Uint8Array
  rms: number
  peak: number
  droppedBefore: number
}

function readBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value
  const packed = value as { to_array_buffer?: () => ArrayBuffer } | null | undefined
  return typeof packed?.to_array_buffer === 'function' ? new Uint8Array(packed.to_array_buffer()) : new Uint8Array(0)
}

export interface NativeCameraFrame {
  width: number
  height: number
  /** Stays a Godot object: its bytes do not come to JavaScript. */
  rgba: PackedByteArray
}

export interface NativeVideoFrame {
  width: number
  height: number
  /** Where the texture has the pixel at u, v: `x + a * u + b * v`, `y + c * u + d * v`. The picture can lie on its side there. */
  start: readonly [number, number]
  turn: readonly [number, number, number, number]
  /** The texture as the graphics library names it. 0 when the player writes into the one that it was given. */
  handle: number
}

function readEdges(value: unknown, name: string): InsetEdges {
  return {
    top: readNumber(value, `${name}Top`),
    right: readNumber(value, `${name}Right`),
    bottom: readNumber(value, `${name}Bottom`),
    left: readNumber(value, `${name}Left`),
  }
}

/** `os` as `OS.get_name()` says it; `singletonName` as the add-on registers it. */
export function createMobileNative(os: string, singletonName: string) {
  const singleton = (): MobileSingleton | null => {
    if (!Engine.has_singleton(singletonName)) return null
    return Engine.get_singleton(singletonName) as unknown as MobileSingleton
  }

  const call = (method: string, ...args: Array<string | number | boolean>): unknown => singleton()?.call(method, ...args)

  /**
   * Call a method that older add-ons do not have, which gives `undefined` then.
   * Godot throws there, and `has_method()` is false for every method of an Android plugin.
   */
  const callNewer = (...request: Parameters<typeof call>): unknown => {
    try {
      return call(...request)
    } catch (error) {
      if (String(error).includes('invalid method')) return undefined
      throw error
    }
  }

  /** Call a method that returns a boolean: Godot gives the ones of Android plugins as 1 and 0. */
  const ask = (...request: Parameters<typeof call>): boolean => Number(call(...request) ?? 0) === 1

  return {
    call,
    isPlatform(): boolean {
      return String(OS.get_name()) === os
    },
    isAvailable(): boolean {
      return singleton() !== null
    },
    version(): string | null {
      const version = call('getAddonVersion')
      return typeof version === 'string' ? version : null
    },
    onEventsPending(handler: () => void): () => void {
      const target = singleton()
      if (!target) return () => undefined
      const callable = new Callable(Callable.create(handler))
      target.connect('events_pending', callable)
      return () => target.disconnect('events_pending', callable)
    },
    takeEvents(): NativeEventBatch {
      const batch = call('takeEvents')
      return {
        dropped: readNumber(batch, 'dropped'),
        events: readList(readField(batch, 'events')).map((data) => ({ type: readString(data, 'type'), data })),
      }
    },
    takeInitialUrl(): string | null {
      const url = call('takeInitialUrl')
      return typeof url === 'string' && url !== '' ? url : null
    },
    /** `redirectPrefixes` are for a browser that must know them before it opens the page. */
    openPage(id: number, url: string, toolbarColor: string, _redirectPrefixes: readonly string[]): void {
      call('openPage', id, url, toolbarColor)
    },
    requestSecureStorage(id: number, operation: SecureStorageOperation, store: string, item: string, value: string): void {
      call('secureStorage', id, operation, store, item, value)
    },
    readSecureStorageReply(data: unknown): NativeSecureStorageReply {
      if (!readBoolean(data, 'ok')) {
        return { ok: false, reason: readString(data, 'reason'), error: readString(data, 'error') }
      }
      return { ok: true, value: readBoolean(data, 'found') ? readString(data, 'value') : null }
    },
    readInsets(): NativeWindowInsets {
      const data = call('readInsets')
      const keyboardNow = readField(data, 'keyboardNow')
      return {
        statusBar: readNumber(data, 'statusBar'),
        navigationBar: readNumber(data, 'navigationBar'),
        cutout: readEdges(data, 'cutout'),
        safeArea: readEdges(data, 'safe'),
        keyboardTarget: readNumber(data, 'keyboard'),
        // On iOS, Godot tells the height only when the keyboard has arrived.
        ...(typeof keyboardNow === 'number' ? { keyboardNow } : {}),
        keyboardVisible: readBoolean(data, 'keyboardVisible'),
      }
    },
    setSystemBars(style: string, navigationBar: boolean): void {
      call('setSystemBars', style, navigationBar)
    },
    setBackEnabled(enabled: boolean): void {
      call('setBackEnabled', enabled)
    },
    leaveApp(): void {
      call('leaveApp')
    },
    pickFiles(id: number, options: { accept: string; multiple: boolean; maxBytes: number; source: string }): void {
      call('pickFiles', id, JSON.stringify(options))
    },
    readPickedFiles(data: unknown): PickedFile[] {
      return readList(readField(data, 'files')).map((file) => ({
        name: readString(file, 'name'),
        type: readString(file, 'mime'),
        size: readNumber(file, 'size'),
        lastModified: readNumber(file, 'lastModified'),
        path: readString(file, 'path'),
      }))
    },
    saveFile(id: number, request: SaveFileRequest): void {
      call('saveFile', id, JSON.stringify(request))
    },
    share(id: number, content: { title: string; text: string; files: string[] }): void {
      call('share', id, JSON.stringify(content))
    },
    queryPermission(name: string): DevicePermissionState {
      return word(call('queryPermission', name), PERMISSION_STATES, 'unknown')
    },
    requestPermission(id: number, name: string): void {
      call('requestPermission', id, name)
    },
    readPermission(data: unknown): DevicePermissionState {
      return word(readField(data, 'state'), PERMISSION_STATES, 'unknown')
    },
    openAppSettings(): void {
      call('openAppSettings')
    },
    startMicrophone(
      id: number,
      options: { sampleRate: number; blockMs: number; maxQueueMs: number; voiceProcessing: boolean; keepWhileInactive: boolean },
      outputs: NativeMicrophoneOutputs,
    ): void {
      call('startMicrophone', id, JSON.stringify({ ...options, outputs }))
    },
    setMicrophoneOutputs(id: number, outputs: NativeMicrophoneOutputs): void {
      call('setMicrophoneOutputs', id, JSON.stringify(outputs))
    },
    /** Godot hands each block to `target`; JavaScript does not see it. */
    connectMicrophone(target: NativeCallable): () => void {
      const plugin = singleton()
      plugin?.connect('microphone_block', target)
      return () => plugin?.disconnect('microphone_block', target)
    },
    stopMicrophone(id: number): void {
      call('stopMicrophone', id)
    },
    takeMicrophoneBlocks(id: number): NativeMicrophoneBlock[] {
      return readList(readField(call('takeMicrophoneBlocks', id), 'blocks')).map((block) => ({
        pcm16: readBytes(readField(block, 'pcm')),
        rms: readNumber(block, 'rms'),
        peak: readNumber(block, 'peak'),
        droppedBefore: readNumber(block, 'droppedBefore'),
      }))
    },
    openCamera(id: number, options: { facing: string; width: number; height: number }): void {
      call('openCamera', id, JSON.stringify(options))
    },
    /** The newest picture; null when it was taken already. */
    takeCameraFrame(id: number): NativeCameraFrame | null {
      const frame = call('takeCameraFrame', id)
      const width = readNumber(frame, 'width')
      if (width === 0) return null
      return { width, height: readNumber(frame, 'height'), rgba: readField(frame, 'rgba') as PackedByteArray }
    },
    readCameraGrey(id: number, width: number, height: number): Uint8Array {
      return readBytes(call('readCameraGrey', id, width, height))
    },
    takeCameraJpeg(id: number, reply: number, options: { long: number; short: number; quality: number }): void {
      call('takeCameraJpeg', id, reply, options.long, options.short, options.quality)
    },
    readCameraJpeg(data: unknown): Uint8Array {
      return readBytes(readField(data, 'jpeg'))
    },
    closeCamera(id: number): void {
      call('closeCamera', id)
    },
    /** `target` is the texture for the pictures, for a player that writes into one. */
    openVideo(id: number, options: { url: string; preload: string; target: number }): void {
      call('openVideo', id, JSON.stringify(options))
    },
    playVideo(id: number): void {
      call('playVideo', id)
    },
    pauseVideo(id: number): void {
      call('pauseVideo', id)
    },
    // Whole numbers: thousandths of a second and of the value.
    seekVideo(id: number, ms: number): void {
      call('seekVideo', id, ms)
    },
    setVideo(id: number, volume: number, rate: number): void {
      call('setVideo', id, Math.round(volume * 1000), Math.round(rate * 1000))
    },
    closeVideo(id: number): void {
      call('closeVideo', id)
    },
    readVideoPosition(id: number): number {
      return Number(call('readVideoPosition', id) ?? 0) / 1000
    },
    readVideoBuffered(id: number): [number, number][] {
      const list = readList(call('readVideoBuffered', id)).map((ms) => Number(ms) / 1000)
      return Array.from({ length: list.length >> 1 }, (_, index) => [list[index * 2], list[index * 2 + 1]])
    },
    /** Makes the newest picture the current one; null when it was already. Call it in the thread that draws. */
    takeVideoFrame(id: number): NativeVideoFrame | null {
      const frame = call('takeVideoFrame', id)
      const width = readNumber(frame, 'width')
      if (width === 0) return null
      const number = (name: string): number => readNumber(frame, name)
      return { width, height: number('height'), start: [number('x'), number('y')], turn: [number('a'), number('b'), number('c'), number('d')], handle: number('handle') }
    },
    requestAudioFocus(id: number, voice: boolean, mayDuck: boolean): boolean {
      return ask('requestAudioFocus', id, voice, mayDuck)
    },
    releaseAudioFocus(id: number): void {
      call('releaseAudioFocus', id)
    },
    readFocusState(data: unknown): AudioFocusState {
      return word(readField(data, 'state'), FOCUS_STATES, 'lost')
    },
    readAudioOutput(): AudioOutput {
      return word(call('readAudioOutput'), OUTPUTS, 'other')
    },
    /** The one that the phone takes first is the first; null from an older add-on. */
    readMicrophones(): MicrophoneDescription[] | null {
      const reply = callNewer('readMicrophones')
      if (typeof reply !== 'object' || reply === null) return null
      return readList(readField(reply, 'devices')).map((device) => ({ id: readString(device, 'id'), name: readString(device, 'name') }))
    },
    watchAudioRoute(on: boolean): void {
      call('watchAudioRoute', on)
    },
    readAudioRoute(data: unknown): AudioRoute {
      return { output: word(readField(data, 'output'), OUTPUTS, 'other'), becomingNoisy: readBoolean(data, 'becomingNoisy') }
    },
    readLocales(): string[] {
      return String(call('readLocales') ?? '').split(',').filter((locale) => locale !== '')
    },
    /** Null from an older add-on. */
    readTimeZone(): string | null {
      const name = callNewer('readTimeZone')
      return typeof name === 'string' && name !== '' ? name : null
    },
    readAppState(data: unknown): AppStateEvent {
      return { state: word(readField(data, 'state'), APP_STATES, 'active'), at: readNumber(data, 'at') }
    },
    readNetwork(): NetworkState {
      return this.readNetworkState(call('readNetwork'))
    },
    readNetworkState(data: unknown): NetworkState {
      return {
        online: readBoolean(data, 'online'),
        validated: readBoolean(data, 'validated'),
        type: word(readField(data, 'network'), NETWORKS, 'none'),
        metered: readBoolean(data, 'metered'),
      }
    },
    watchNetwork(on: boolean): void {
      call('watchNetwork', on)
    },
    hapticFeedback(kind: HapticKind): boolean {
      return ask('hapticFeedback', kind)
    },
    startSensor(kind: MotionSensorKind, hz: number): boolean {
      return ask('startSensor', kind, hz)
    },
    readSensor(kind: MotionSensorKind): MotionSensorValue {
      const data = call('readSensor', kind)
      return {
        x: readNumber(data, 'x'),
        y: readNumber(data, 'y'),
        z: readNumber(data, 'z'),
        w: readNumber(data, 'w'),
        timestamp: readNumber(data, 'timestamp'),
      }
    },
    stopSensor(kind: MotionSensorKind): void {
      call('stopSensor', kind)
    },
    setNotificationChannel(channel: NotificationChannel): void {
      call('setNotificationChannel', JSON.stringify(channel))
    },
    showNotification(notification: { id: string; channel: string; title: string; body: string; openUrl: string }): boolean {
      return ask('showNotification', JSON.stringify(notification))
    },
    cancelNotification(id: string): void {
      call('cancelNotification', id)
    },
    /** The answer is the event `push-token`, which also comes when the token changes. */
    requestPushToken(): void {
      call('requestPushToken')
    },
    startDownload(id: number, request: { url: string; key: string; path: string; title: string }): void {
      call('startDownload', id, JSON.stringify(request))
    },
    cancelDownload(id: number): void {
      call('cancelDownload', id)
    },
    readDownloads(data: unknown): Array<{ id: number; received: number; total: number }> {
      return readList(readField(data, 'items')).map((item) => ({
        id: readNumber(item, 'id'),
        received: readNumber(item, 'received'),
        total: Math.max(0, readNumber(item, 'total')),
      }))
    },
  }
}

export type MobileNative = ReturnType<typeof createMobileNative>
