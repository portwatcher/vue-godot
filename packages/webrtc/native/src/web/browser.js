// The core for the web: the browser has the connections, and this gives them the commands and the events of
// core/src/protocol.rs. SConstruct puts it into the library, and core.cpp is its only caller. `shared()` is the memory of Godot.
;(shared) => {
  const connections = new Map()
  const screens = new Map()
  const speakers = new Map()
  let last = 0
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  /** A browser takes 16 MiB for each channel, and closes the channel or throws after that. */
  const MAX_BUFFERED = 8 * 1024 * 1024
  /** What browsers use for sound over a connection, and what Godot asks for. */
  const RATE = 48000
  const DIRECTIONS = { sendrecv: 'sendrecv', sendonly: 'recvonly', recvonly: 'sendonly', inactive: 'inactive' }

  // ---- Descriptions ----

  /** The media sections, with port 0 without `a=bundle-only` for one that is not in use. */
  const sectionsOf = (sdp) =>
    sdp
      .split(/^(?=m=)/m)
      .slice(1)
      .map((text, index) => ({
        index,
        kind: text.slice(2, text.indexOf(' ')),
        mid: /^a=mid:(\S+)/m.exec(text)?.[1] ?? String(index),
        direction: /^a=(sendrecv|sendonly|recvonly|inactive)\s*$/m.exec(text)?.[1] ?? 'sendrecv',
        isUsed: text.split(' ', 2)[1] !== '0' || /^a=bundle-only/m.test(text),
      }))

  class Connection {
    pc = null
    events = []
    /** Each step waits for the ones before it. */
    steps = Promise.resolve()
    channels = new Map()
    /** Odd numbers are for the channels of the other side. */
    nextKey = 1
    /** The transceivers without a line in an offer, by the names of their tracks. */
    waiting = new Map()
    offer = null
    answer = null
    isSecure = false
    /** What each line gives its media to: they can be known before the line is. */
    outputs = new Map()
    mouths = new Map()
    /** The last numbers of `getStats()`. */
    remoteLine = 0

    tell(event) {
      this.events.push({ kind: 0, key: 0, bytes: encoder.encode(JSON.stringify(event)) })
    }

    configure({ servers, relayOnly }) {
      const configuration = { iceServers: servers, iceTransportPolicy: relayOnly ? 'relay' : 'all', bundlePolicy: 'max-bundle' }
      if (this.pc) return this.pc.setConfiguration(configuration)
      const pc = (this.pc = new RTCPeerConnection(configuration))
      pc.onicecandidate = ({ candidate, url }) => {
        if (!candidate?.candidate) return
        this.tell({
          type: 'candidate',
          candidate: candidate.candidate,
          ufrag: candidate.usernameFragment ?? '',
          url: candidate.url ?? url ?? null,
          relayProtocol: candidate.relayProtocol ?? null,
        })
      }
      pc.onicecandidateerror = ({ url, errorCode, errorText }) => this.tell({ type: 'candidateError', url: url ?? '', code: errorCode, text: errorText ?? '' })
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState !== 'new') this.tell({ type: 'gathering', state: pc.iceGatheringState })
      }
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState !== 'closed') this.tell({ type: 'ice', state: pc.iceConnectionState })
      }
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'connected' && !this.isSecure) {
          this.isSecure = true
          this.tell({ type: 'secure' })
        }
        // The encryption can fail while the way is there.
        if (pc.connectionState === 'failed' && pc.iceConnectionState !== 'failed') this.tell({ type: 'ice', state: 'failed' })
      }
      pc.ontrack = ({ track, transceiver }) => {
        track.addEventListener('unmute', () => {
          if (transceiver.mid !== null) this.tell({ type: 'media', mid: transceiver.mid })
        })
      }
      pc.ondatachannel = ({ channel }) => {
        const key = this.nextKey
        this.nextKey += 2
        const { id, label, protocol, ordered, maxRetransmits, maxPacketLifeTime } = channel
        this.tell({ type: 'channel', key, stream: id, label, protocol, ordered, maxRetransmits, maxPacketLifeTime })
        this.listen(key, channel)
      }
    }

    listen(key, channel) {
      const entry = { channel, waiting: [], waitingBytes: 0, isOpen: false, openedAt: Infinity, takesMessages: false, isEnding: false, queued: 0, sent: 0, sentMessages: 0, receivedMessages: 0, received: 0 }
      this.channels.set(key, entry)
      channel.binaryType = 'arraybuffer'
      // The JavaScript part of the package opens a channel of the other side itself.
      let isKnown = key % 2 === 1
      const open = () => {
        entry.isOpen = true
        if (!isKnown) this.tell({ type: 'channelOpen', key, stream: channel.id })
        isKnown = true
      }
      channel.onopen = () => {
        // Chrome can send this event again.
        entry.openedAt = Math.min(entry.openedAt, performance.now())
        open()
      }
      channel.onmessage = ({ data }) => {
        // Chrome can give the first message before this event.
        open()
        const isText = typeof data === 'string'
        const bytes = isText ? encoder.encode(data) : new Uint8Array(data)
        entry.receivedMessages++
        entry.received += bytes.length
        this.events.push({ kind: isText ? 1 : 2, key, bytes })
      }
      channel.bufferedAmountLowThreshold = MAX_BUFFERED / 2
      channel.onbufferedamountlow = () => this.empty(entry)
      channel.onclose = () => {
        this.channels.delete(key)
        this.tell({ type: 'channelClosed', key })
      }
    }

    send(key, isBinary, bytes) {
      const entry = this.channels.get(key)
      // What comes while it is not open yet waits: `lookAtChannels` tries again.
      if (!entry || entry.channel.readyState === 'closing' || entry.channel.readyState === 'closed') return
      entry.waiting.push({ data: isBinary ? bytes : decoder.decode(bytes), size: bytes.length })
      entry.waitingBytes += bytes.length
      entry.queued += bytes.length
      entry.sentMessages++
      this.empty(entry)
    }

    /** Gives the browser as much as it takes. */
    empty(entry) {
      const { channel, waiting } = entry
      if (!entry.takesMessages && waiting.length > 0) return
      let count = 0
      while (count < waiting.length && channel.readyState === 'open' && channel.bufferedAmount < MAX_BUFFERED) {
        const { data, size } = waiting[count++]
        channel.send(data)
        entry.waitingBytes -= size
      }
      waiting.splice(0, count)
      if (entry.isEnding && waiting.length === 0) channel.close()
    }

    /** Once for each frame. The browser tells how much waits, but not each change. */
    lookAtChannels() {
      for (const [key, entry] of this.channels) {
        // Chrome 158 loses now and then what a page sends as soon as it has a channel, without an error: of 30150 messages 22 in
        // `ondatachannel`, 3 in `onopen`, and none a frame later.
        entry.takesMessages ||= performance.now() - entry.openedAt >= 16
        if (entry.waiting.length > 0) this.empty(entry)
        // Chrome 159 does this now and then to a channel that is open, and then it takes no message any more.
        if (entry.isOpen && entry.channel.readyState === 'connecting') {
          entry.isOpen = false
          console.warn(`[vuegodot_webrtc] the browser no longer sends on the open channel "${entry.channel.label}"`)
        }
        const sent = entry.queued - entry.waitingBytes - entry.channel.bufferedAmount
        if (sent > entry.sent) this.tell({ type: 'channelSent', key, bytes: sent - entry.sent })
        entry.sent = Math.max(sent, entry.sent)
      }
    }

    find(mid) {
      return this.pc?.getTransceivers().find((one) => one.mid === mid)
    }

    /** Two of an offer have no line yet: the browser gives them one in the order in which they came. */
    async createOffer({ media, iceRestart }) {
      const { pc } = this
      if (pc.signalingState === 'have-remote-offer') await pc.setRemoteDescription({ type: 'rollback' })
      const wanted = new Set()
      for (const { mid, kind, direction, track } of media) {
        let transceiver = mid === null ? this.waiting.get(track) : this.find(mid)
        if (!transceiver) {
          // An offer that was taken back: its lines are gone, or it was in the names of another one.
          transceiver = pc.addTransceiver(kind, { direction })
          this.waiting.set(track, transceiver)
        }
        transceiver.direction = direction
        wanted.add(transceiver)
      }
      for (const [track, transceiver] of this.waiting) {
        if (wanted.has(transceiver)) continue
        if (transceiver.mid === null) transceiver.stop()
        this.waiting.delete(track)
      }
      this.offer = await pc.createOffer({ iceRestart })
      const known = new Set(pc.getTransceivers().map(({ mid }) => mid))
      const lines = sectionsOf(this.offer.sdp).filter(({ mid, kind, isUsed }) => isUsed && kind !== 'application' && !known.has(mid))
      const fresh = pc.getTransceivers().filter((one) => one.mid === null && wanted.has(one))
      const mids = new Map(fresh.map((one, index) => [one, lines[index]?.mid]))
      return {
        sdp: this.offer.sdp,
        mids: media.map(({ mid, track }) => mid ?? mids.get(this.waiting.get(track)) ?? ''),
      }
    }

    async checkOffer({ sdp }) {
      const other = new RTCPeerConnection()
      try {
        await other.setRemoteDescription({ type: 'offer', sdp })
      } finally {
        other.close()
      }
      return null
    }

    async acceptOffer({ sdp }) {
      const { pc } = this
      if (pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' })
      await pc.setRemoteDescription({ type: 'offer', sdp })
      const sections = sectionsOf(sdp)
      this.remoteLine = sections.find(({ isUsed }) => isUsed)?.index ?? 0
      for (const { mid, direction, isUsed } of sections) {
        const transceiver = this.find(mid)
        if (transceiver && isUsed) transceiver.direction = DIRECTIONS[direction]
      }
      this.answer = await pc.createAnswer()
      return { sdp: this.answer.sdp }
    }

    async acceptAnswer({ sdp }) {
      await this.pc.setRemoteDescription({ type: 'answer', sdp })
      this.remoteLine = sectionsOf(sdp).find(({ isUsed }) => isUsed)?.index ?? 0
      this.connect()
      return null
    }

    async addCandidate({ candidate }) {
      await this.pc.addIceCandidate({ candidate, sdpMLineIndex: this.remoteLine })
      return null
    }

    async useOffer() {
      await this.pc.setLocalDescription(this.offer)
      this.offer = null
      for (const [track, { mid }] of this.waiting) if (mid !== null) this.waiting.delete(track)
      this.connect()
    }

    /** The search for candidates begins with the description. */
    async gather() {
      if (!this.answer) return
      const { answer } = this
      this.answer = null
      await this.pc.setLocalDescription(answer)
      this.connect()
    }

    async rollback() {
      if (this.pc.signalingState === 'have-local-offer') await this.pc.setLocalDescription({ type: 'rollback' })
    }

    /** Gives the media to their outputs, and the microphones to their lines, as far as the lines are there. */
    connect() {
      for (const [mid, outputs] of this.outputs) {
        const receiver = this.find(mid)?.receiver
        if (receiver) for (const output of outputs) output.take(receiver)
      }
      for (const [mid, mouth] of this.mouths) {
        const sender = this.find(mid)?.sender
        if (sender && mouth.track && sender.track !== mouth.track) void sender.replaceTrack(mouth.track).catch(() => undefined)
      }
    }

    give(mid, output) {
      for (const [other, outputs] of this.outputs) if (other !== mid) outputs.delete(output)
      this.outputs.set(mid, (this.outputs.get(mid) ?? new Set()).add(output))
      this.connect()
    }

    /** The numbers with the names of `NativeStats`. */
    async stats() {
      const report = await this.pc.getStats()
      const all = (type) => [...report.values()].filter((one) => one.type === type)
      const candidate = ({ address, ip, port, candidateType, priority, url, relayProtocol }) => ({
        address: address ?? ip ?? '',
        port: port ?? 0,
        type: candidateType,
        priority: priority ?? 0,
        url,
        relayProtocol,
      })
      const place = (one) => {
        const address = one?.address ?? one?.ip ?? ''
        return `${address.includes(':') ? `[${address}]` : address}:${one?.port ?? 0}`
      }
      const [transport] = all('transport')
      const pair = report.get(transport?.selectedCandidatePairId) ?? all('candidate-pair').find(({ nominated, state }) => nominated && state === 'succeeded')
      const media = (one) => ({ mid: one.mid ?? '', nacks: one.nackCount ?? 0, plis: one.pliCount ?? 0, firs: one.firCount ?? 0 })
      const clock = { audio: 48000, video: 90000 }
      return {
        age: 0,
        bytesSent: pair?.bytesSent ?? 0,
        bytesReceived: pair?.bytesReceived ?? 0,
        pair: pair
          ? {
              local: place(report.get(pair.localCandidateId)),
              remote: place(report.get(pair.remoteCandidateId)),
              roundTripTime: pair.currentRoundTripTime ?? null,
              totalRoundTripTime: pair.totalRoundTripTime ?? 0,
              responsesReceived: pair.responsesReceived ?? 0,
            }
          : null,
        local: all('local-candidate').map(candidate),
        remote: all('remote-candidate').map(candidate),
        inbound: all('inbound-rtp').map((one) => ({
          ...media(one),
          bytes: one.bytesReceived,
          packets: one.packetsReceived,
          jitter: (one.jitter ?? 0) * clock[one.kind],
          video:
            one.kind === 'video'
              ? {
                  decoded: one.framesDecoded ?? 0,
                  keyFrames: one.keyFramesDecoded ?? 0,
                  width: one.frameWidth ?? 0,
                  height: one.frameHeight ?? 0,
                  shown: 0,
                  dropped: one.framesDropped ?? 0,
                }
              : null,
          audio:
            one.kind === 'audio'
              ? {
                  samples: one.totalSamplesReceived ?? 0,
                  concealed: one.concealedSamples ?? 0,
                  concealments: one.concealmentEvents ?? 0,
                  delay: one.jitterBufferDelay ?? 0,
                  emitted: one.jitterBufferEmittedCount ?? 0,
                  level: one.audioLevel ?? 0,
                }
              : null,
        })),
        outbound: all('outbound-rtp').map((one) => ({ ...media(one), bytes: one.bytesSent, packets: one.packetsSent })),
        channels: [...this.channels].map(([key, { channel, sent, sentMessages, received, receivedMessages }]) => ({
          key,
          label: channel.label,
          protocol: channel.protocol,
          messagesSent: sentMessages,
          bytesSent: sent,
          messagesReceived: receivedMessages,
          bytesReceived: received,
        })),
      }
    }

    command({ op, id, ...values }) {
      switch (op) {
        case 'configure':
          return this.configure(values)
        case 'openChannel': {
          const { key, label, protocol, ordered, maxRetransmits, maxPacketLifeTime, negotiated } = values
          const own = negotiated === undefined ? {} : { negotiated: true, id: negotiated }
          return this.listen(key, this.pc.createDataChannel(label, { protocol, ordered, maxRetransmits, maxPacketLifeTime, ...own }))
        }
        case 'closeChannel': {
          const entry = this.channels.get(values.key)
          if (!entry) return
          // The messages before it still go.
          entry.isEnding = true
          return this.empty(entry)
        }
        case 'createOffer':
        case 'checkOffer':
        case 'acceptOffer':
        case 'acceptAnswer':
        case 'addCandidate':
        case 'stats':
        case 'useOffer':
        case 'gather':
        case 'rollback': {
          const step = () => (this.pc.signalingState === 'closed' ? null : this[op](values))
          const result = op === 'stats' ? step() : (this.steps = this.steps.then(step, step))
          result.then(
            (value) => id !== undefined && this.tell({ type: 'reply', id, value: value ?? null }),
            ({ name, message }) => this.tell(id === undefined ? { type: 'log', text: `${op}: ${message}` } : { type: 'reply', id, error: { name, message } }),
          )
          return
        }
        default:
          throw new Error(`unknown command ${op}`)
      }
    }

    close() {
      for (const outputs of this.outputs.values()) for (const output of outputs) output.leave()
      for (const mouth of this.mouths.values()) mouth.close()
      if (!this.pc) return
      for (const name of ['icecandidate', 'icecandidateerror', 'icegatheringstatechange', 'iceconnectionstatechange', 'connectionstatechange', 'track', 'datachannel']) {
        this.pc[`on${name}`] = null
      }
      this.pc.close()
    }
  }

  // ---- Pictures ----

  /** An element that is not in the page plays the track, and tells of each picture. */
  class Screen {
    element = null
    track = null
    receiver = null
    delay = 0
    isFresh = false
    shownAt = 0
    canCopy = 'VideoFrame' in globalThis

    take(receiver) {
      if (this.track === receiver.track) return
      this.leave()
      this.receiver = receiver
      this.track = receiver.track
      this.setDelay(this.delay)
      const element = (this.element = document.createElement('video'))
      element.muted = true
      element.playsInline = true
      element.srcObject = new MediaStream([this.track])
      const next = (_, { presentationTime }) => {
        if (this.element !== element) return
        this.isFresh = true
        this.shownAt = presentationTime
        element.requestVideoFrameCallback(next)
      }
      element.requestVideoFrameCallback(next)
      element.play().catch(() => undefined)
    }

    setDelay(delay) {
      this.delay = delay
      if (this.receiver && 'jitterBufferTarget' in this.receiver) this.receiver.jitterBufferTarget = delay || null
    }

    /** The size of a new picture as one number, or 0. */
    look() {
      const { element, isFresh } = this
      if (!isFresh || !element?.videoWidth) return 0
      return element.videoWidth * 65536 + element.videoHeight
    }

    /** Puts the picture into the memory as RGBA. `state` becomes 1, or 2 without a picture. */
    copy(place, width, height, state) {
      this.isFresh = false
      const end = (value) => Atomics.store(new Int32Array(shared(), state, 1), 0, value)
      if (this.canCopy) {
        let frame
        try {
          frame = new VideoFrame(this.element, { timestamp: 0 })
          const { width: w, height: h } = frame.visibleRect
          // The next one can have another size already.
          if (w !== width || h !== height) {
            frame.close()
            return end(2)
          }
          // The browser does this in a thread of its own.
          frame
            .copyTo(new Uint8Array(shared(), place, width * height * 4), { format: 'RGBA' })
            .then(
              () => end(1),
              () => {
                // Not every browser gives other colors than the ones of the decoder.
                this.canCopy = false
                end(2)
              },
            )
            .finally(() => frame.close())
          return
        } catch {
          frame?.close()
          this.canCopy = false
        }
      }
      const canvas = (this.canvas ??= document.createElement('canvas'))
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
      const context = (this.context ??= canvas.getContext('2d', { alpha: false, willReadFrequently: true }))
      try {
        context.drawImage(this.element, 0, 0, width, height)
        new Uint8Array(shared(), place, width * height * 4).set(context.getImageData(0, 0, width, height).data)
        end(1)
      } catch {
        end(2)
      }
    }

    leave() {
      const { element } = this
      this.element = this.track = this.receiver = null
      this.isFresh = false
      if (element) {
        element.pause()
        element.srcObject = null
      }
    }
  }

  // ---- Sound ----

  /**
   * The threads of the sound work with rings in the memory of Godot: four numbers, which are the frame to write, the frame to
   * read, whether Godot is done with it, and whether the browser is, then `size` frames of two values. core.cpp has the other
   * ends.
   */
  const WORKLET = `
    class Ring extends AudioWorkletProcessor {
      constructor({ processorOptions: { memory, place, size } }) {
        super()
        this.numbers = new Int32Array(memory, place, 4)
        this.values = new Float32Array(memory, place + 16, size * 2)
        this.size = size
      }
      /** False at the end: nobody touches the memory after that. */
      goesOn() {
        if (Atomics.load(this.numbers, 2) === 0) return true
        Atomics.store(this.numbers, 3, 1)
        return false
      }
    }
    registerProcessor('vuegodot-ear', class extends Ring {
      process([input]) {
        if (!this.goesOn()) return false
        const [left, right = left] = input
        if (!left) return true
        const start = Atomics.load(this.numbers, 0)
        for (let index = 0; index < left.length; index++) {
          const place = ((start + index) & (this.size - 1)) * 2
          this.values[place] = left[index]
          this.values[place + 1] = right[index]
        }
        Atomics.store(this.numbers, 0, (start + left.length) | 0)
        return true
      }
    })
    registerProcessor('vuegodot-mouth', class extends Ring {
      isPlaying = false
      process(_, [[output]]) {
        if (!this.goesOn()) return false
        const wait = sampleRate / 25
        const written = Atomics.load(this.numbers, 0)
        let read = Atomics.load(this.numbers, 1)
        const waiting = (written - read) | 0
        if (!this.isPlaying && waiting < wait) return true
        // Old sound goes away.
        if (!this.isPlaying || waiting > wait * 4) read = (written - wait) | 0
        this.isPlaying = ((written - read) | 0) >= output.length
        if (!this.isPlaying) return true
        for (let index = 0; index < output.length; index++) output[index] = this.values[((read + index) & (this.size - 1)) * 2]
        Atomics.store(this.numbers, 1, (read + output.length) | 0)
        return true
      }
    })`

  const contexts = new Map()
  /** A context with its worklet. Firefox takes received sound only with the rate of the loudspeaker, thus without one. */
  function openSound(sampleRate) {
    let entry = contexts.get(sampleRate)
    if (!entry) {
      const context = new AudioContext(sampleRate ? { sampleRate, latencyHint: 'interactive' } : {})
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
      entry = { context, ready: context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)) }
      contexts.set(sampleRate, entry)
      // Browsers allow sound only after the first touch of the page.
      const wake = () => {
        if (context.state === 'suspended') void context.resume().catch(() => undefined)
      }
      for (const name of ['pointerup', 'keydown', 'touchend']) addEventListener(name, wake, { capture: true, passive: true })
      wake()
    }
    return entry
  }

  const makeRing = (context, name, place, size, options) => new AudioWorkletNode(context, name, { processorOptions: { memory: shared(), place, size }, ...options })
  const isDone = (place) => Atomics.load(new Int32Array(shared(), place, 4), 2) !== 0
  const letGo = (place) => Atomics.store(new Int32Array(shared(), place, 4), 3, 1)

  class Speaker {
    receiver = null
    track = null
    source = null
    element = null
    ring = null
    delay = 0

    constructor(place, size, setRate) {
      Object.assign(this, { place, size, setRate })
    }

    take(receiver) {
      if (this.track === receiver.track) return
      this.leave()
      this.receiver = receiver
      this.track = receiver.track
      this.setDelay(this.delay)
      const stream = new MediaStream([this.track])
      // Chrome decodes only what an element plays.
      this.element = new Audio()
      this.element.muted = true
      this.element.srcObject = stream
      this.element.play().catch(() => undefined)
      void this.connect(stream, RATE).catch(() => this.connect(stream)).catch((error) => console.warn(`[vuegodot_webrtc] no sound: ${error.message}`))
    }

    async connect(stream, rate) {
      const { track } = this
      const { context, ready } = openSound(rate)
      const source = context.createMediaStreamSource(stream)
      await ready
      if (this.track !== track || isDone(this.place)) return
      this.source = source
      if (!this.ring) {
        this.setRate(context.sampleRate)
        this.ring = makeRing(context, 'vuegodot-ear', this.place, this.size, { numberOfInputs: 1, numberOfOutputs: 1 })
        // It gives silence. Without a way to the end nothing runs it.
        this.ring.connect(context.destination)
      }
      source.connect(this.ring)
    }

    setDelay(delay) {
      this.delay = delay
      if (this.receiver && 'jitterBufferTarget' in this.receiver) this.receiver.jitterBufferTarget = delay || null
    }

    leave() {
      this.source?.disconnect()
      if (this.element) this.element.srcObject = null
      this.receiver = this.track = this.source = this.element = null
    }

    close() {
      this.leave()
      if (this.ring) this.ring.disconnect()
      if (!this.ring || this.ring.context.state !== 'running') letGo(this.place)
    }
  }

  /** The sound of a microphone of the app, for a line. */
  class Mouth {
    track = null

    constructor(place, size, connected) {
      const { context, ready } = openSound(RATE)
      const destination = new MediaStreamAudioDestinationNode(context, { channelCount: 1 })
      this.place = place
      this.track = destination.stream.getAudioTracks()[0]
      void ready.then(() => {
        if (isDone(place)) return
        this.ring = makeRing(context, 'vuegodot-mouth', place, size, { numberOfInputs: 0, outputChannelCount: [1] })
        this.ring.connect(destination)
        connected()
      })
    }

    close() {
      this.track.stop()
      this.ring?.disconnect()
      if (!this.ring || this.ring.context.state !== 'running') letGo(this.place)
    }
  }

  return {
    open() {
      connections.set(++last, new Connection())
      return last
    },
    command(id, text) {
      try {
        connections.get(id).command(JSON.parse(text))
        return true
      } catch (error) {
        console.warn(`[vuegodot_webrtc] ${error.message}`)
        return false
      }
    },
    send: (id, key, isBinary, bytes) => connections.get(id)?.send(key, isBinary, bytes),
    look: (id) => connections.get(id)?.lookAtChannels(),
    /** The first event stays until `take`. */
    first: (id) => connections.get(id)?.events[0],
    take: (id) => connections.get(id)?.events.shift(),
    close(id) {
      connections.get(id)?.close()
      connections.delete(id)
    },
    openScreen() {
      screens.set(++last, new Screen())
      return last
    },
    show: (id, mid, screen) => connections.get(id)?.give(mid, screens.get(screen)),
    delayScreen: (id, delay) => screens.get(id)?.setDelay(delay),
    lookAtScreen: (id) => screens.get(id)?.look() ?? 0,
    /** For how long the browser has had the picture, in milliseconds. */
    ageOf: (id) => Math.max(0, performance.now() - screens.get(id).shownAt),
    copy: (id, ...values) => screens.get(id)?.copy(...values),
    closeScreen(id) {
      const screen = screens.get(id)
      screen?.leave()
      for (const { outputs } of connections.values()) for (const some of outputs.values()) some.delete(screen)
      screens.delete(id)
    },
    openSpeaker(place, size, setRate) {
      speakers.set(++last, new Speaker(place, size, setRate))
      return last
    },
    play: (id, mid, speaker) => connections.get(id)?.give(mid, speakers.get(speaker)),
    delaySpeaker: (id, delay) => speakers.get(id)?.setDelay(delay),
    closeSpeaker(id) {
      const speaker = speakers.get(id)
      speaker?.close()
      for (const { outputs } of connections.values()) for (const some of outputs.values()) some.delete(speaker)
      speakers.delete(id)
    },
    openMouth(id, mid, place, size) {
      const connection = connections.get(id)
      if (!connection) return letGo(place)
      connection.mouths.get(mid)?.close()
      connection.mouths.set(mid, new Mouth(place, size, () => connection.connect()))
      connection.connect()
    },
  }
}
