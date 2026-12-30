/** The global names of WebRTC, for a project without the types of a browser. */
import type * as webrtc from './index.js'

declare global {
  type RTCConfiguration = webrtc.GodotRTCConfiguration
  type RTCDataChannel = webrtc.GodotRTCDataChannel
  type RTCDataChannelEvent = webrtc.GodotRTCDataChannelEvent
  type RTCDataChannelInit = webrtc.GodotRTCDataChannelInit
  type RTCIceCandidate = webrtc.GodotRTCIceCandidate
  type RTCIceCandidateInit = webrtc.GodotRTCIceCandidateInit
  type RTCIceServer = webrtc.GodotRTCIceServer
  type RTCPeerConnection = webrtc.GodotRTCPeerConnection
  type RTCPeerConnectionIceErrorEvent = webrtc.GodotRTCPeerConnectionIceErrorEvent
  type RTCPeerConnectionIceEvent = webrtc.GodotRTCPeerConnectionIceEvent
  type RTCRtpReceiver = webrtc.GodotRTCRtpReceiver
  type RTCRtpSender = webrtc.GodotRTCRtpSender
  type RTCRtpTransceiver = webrtc.GodotRTCRtpTransceiver
  type RTCSessionDescription = webrtc.GodotRTCSessionDescription
  type RTCSessionDescriptionInit = webrtc.GodotRTCSessionDescriptionInit
  type RTCStatsReport = webrtc.GodotRTCStatsReport
  type RTCTrackEvent = webrtc.GodotRTCTrackEvent

  var RTCDataChannel: typeof webrtc.GodotRTCDataChannel
  var RTCDataChannelEvent: typeof webrtc.GodotRTCDataChannelEvent
  var RTCIceCandidate: typeof webrtc.GodotRTCIceCandidate
  var RTCPeerConnection: typeof webrtc.GodotRTCPeerConnection
  var RTCPeerConnectionIceErrorEvent: typeof webrtc.GodotRTCPeerConnectionIceErrorEvent
  var RTCPeerConnectionIceEvent: typeof webrtc.GodotRTCPeerConnectionIceEvent
  var RTCRtpReceiver: typeof webrtc.GodotRTCRtpReceiver
  var RTCRtpSender: typeof webrtc.GodotRTCRtpSender
  var RTCRtpTransceiver: typeof webrtc.GodotRTCRtpTransceiver
  var RTCSessionDescription: typeof webrtc.GodotRTCSessionDescription
  var RTCTrackEvent: typeof webrtc.GodotRTCTrackEvent
}
