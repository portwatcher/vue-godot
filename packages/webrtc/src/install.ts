import {
  GodotMediaStream,
  GodotMediaStreamTrack,
  GodotMediaStreamTrackEvent,
} from '@vue-godot/browser'
import { GodotRTCDataChannel } from './data-channel.js'
import {
  GodotRTCDataChannelEvent,
  GodotRTCPeerConnectionIceErrorEvent,
  GodotRTCPeerConnectionIceEvent,
  GodotRTCTrackEvent,
} from './events.js'
import { godotHost, hasNativePart } from './godot-host.js'
import { GodotRTCIceCandidate } from './ice-candidate.js'
import { setHost } from './native.js'
import { GodotRTCPeerConnection } from './peer-connection.js'
import { GodotRTCSessionDescription } from './session-description.js'
import {
  GodotRTCRtpReceiver,
  GodotRTCRtpSender,
  GodotRTCRtpTransceiver,
} from './transceiver.js'

const GLOBALS: Record<string, unknown> = {
  MediaStream: GodotMediaStream,
  MediaStreamTrack: GodotMediaStreamTrack,
  MediaStreamTrackEvent: GodotMediaStreamTrackEvent,
  RTCDataChannel: GodotRTCDataChannel,
  RTCDataChannelEvent: GodotRTCDataChannelEvent,
  RTCIceCandidate: GodotRTCIceCandidate,
  RTCPeerConnection: GodotRTCPeerConnection,
  RTCPeerConnectionIceErrorEvent: GodotRTCPeerConnectionIceErrorEvent,
  RTCPeerConnectionIceEvent: GodotRTCPeerConnectionIceEvent,
  RTCRtpReceiver: GodotRTCRtpReceiver,
  RTCRtpSender: GodotRTCRtpSender,
  RTCRtpTransceiver: GodotRTCRtpTransceiver,
  RTCSessionDescription: GodotRTCSessionDescription,
  RTCTrackEvent: GodotRTCTrackEvent,
}

/** Whether the add-on is in the project and works on this platform. */
export const isWebRTCSupported = hasNativePart

/**
 * Puts `RTCPeerConnection` and its classes on `globalThis`. Without the add-on
 * it does nothing and returns false, so `'RTCPeerConnection' in window` tells an
 * app the truth.
 */
export function installWebRTC(): boolean {
  if (!hasNativePart()) return false
  setHost(godotHost)
  const target: Record<string, unknown> = globalThis
  for (const [name, value] of Object.entries(GLOBALS)) target[name] ??= value
  return true
}
