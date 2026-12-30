// More calls for chrome.html: a voice, and how much of it comes back through the microphone of the other side. Nothing is
// written to a file, and what the microphone gave is gone with the page.
{
  const FRAME = 0.01
  /** In frames. A room still sounds for a while after a word. */
  const AFTER = 25
  const MOST = 150
  /** In seconds: how much later than its number a voice is here. A person needs a moment to read, and so does the call. */
  const LATE = 0.3
  let voice, kept

  /** Words of a voice that is no recording: a tone like that of a throat, through two filters that make its vowels. */
  function makeVoice() {
    const VOWELS = [[730, 1090], [570, 840], [270, 2290], [530, 1840]]
    const WORDS = [3, 2, 5, 1, 4, 2]
    const PAUSES = [0.6, 1, 0.7, 1.2, 0.8]
    voice = audio.createGain()
    voice.gain.value = 0
    voice.connect(mouth)
    const throat = new OscillatorNode(audio, { type: 'sawtooth', frequency: 130 })
    const level = new GainNode(audio, { gain: 0 })
    const filters = [0, 1].map(() => new BiquadFilterNode(audio, { type: 'bandpass', Q: 5 }))
    for (const filter of filters) throat.connect(filter).connect(level)
    level.connect(voice)
    throat.start()
    let [time, word, count] = [audio.currentTime, 0, 0]
    setInterval(() => {
      while (time < audio.currentTime + 1) {
        for (let syllable = 0; syllable < WORDS[word % WORDS.length]; syllable++) {
          const vowel = VOWELS[count++ % VOWELS.length]
          filters.forEach((filter, index) => filter.frequency.setValueAtTime(vowel[index], time))
          throat.frequency.setValueAtTime(110 + ((count * 17) % 50), time)
          level.gain.setTargetAtTime(1, time, 0.015)
          level.gain.setTargetAtTime(0, time + 0.16, 0.015)
          time += 0.22
        }
        time += PAUSES[word++ % PAUSES.length]
      }
    }, 100)
  }

  /** The samples that left and the ones that came, of the same time. */
  async function record(seconds) {
    const both = audio.createChannelMerger(2)
    const recorder = audio.createScriptProcessor(4096, 2, 1)
    const blocks = [[], []]
    recorder.onaudioprocess = ({ inputBuffer }) => blocks.forEach((list, index) => list.push(inputBuffer.getChannelData(index).slice()))
    mouth.connect(both, 0, 0)
    hearing.connect(both, 0, 1)
    both.connect(recorder).connect(audio.destination)
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    recorder.disconnect()
    mouth.disconnect(both)
    hearing.disconnect(both)
    return blocks.map((list) => {
      const samples = new Float32Array(list.length * 4096)
      list.forEach((block, index) => samples.set(block, index * 4096))
      return samples
    })
  }

  /** The power in each frame. */
  function powers(samples) {
    const size = Math.round(audio.sampleRate * FRAME)
    return Array.from({ length: Math.floor(samples.length / size) }, (_, index) =>
      samples.subarray(index * size, (index + 1) * size).reduce((sum, value) => sum + value * value, 0) / size,
    )
  }
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length
  const decibels = (power) => Math.round(10 * Math.log10(Math.max(power, 1e-12)))

  /** From -1 to 1: how much two lists go up and down together. */
  function likeness(one, other) {
    const [a, b] = [mean(one), mean(other)]
    const product = (f, g) => one.reduce((sum, _, index) => sum + f(index) * g(index), 0)
    const [x, y] = [(index) => one[index] - a, (index) => other[index] - b]
    return product(x, y) / Math.sqrt(product(x, x) * product(y, y)) || 0
  }

  Object.assign(calls, {
    voice(isOn) {
      if (!voice) makeVoice()
      voice.gain.value = isOn ? 1 : 0
    },
    /**
     * How loud the microphone is while the voice speaks here, and in its pauses, in dB. `lag` is the way there and back in
     * milliseconds; without it this looks for the one that fits best.
     */
    async echo(seconds, lag = null) {
      const [sent, came] = (await record(seconds)).map(powers)
      const loud = Math.max(...sent) / 100
      const talks = sent.map((power) => power > loud)
      const at = (frames) => ({ frames, likeness: likeness(sent.slice(0, -MOST), came.slice(frames, frames + sent.length - MOST)) })
      const all = lag === null ? Array.from({ length: MOST }, (_, frames) => at(frames)) : [at(Math.round(lag / 1000 / FRAME))]
      const best = all.reduce((best, one) => (one.likeness > best.likeness ? one : best))
      const later = (wanted) => came.filter((_, index) => index >= best.frames + AFTER && wanted(index - best.frames))
      return {
        lag: Math.round(best.frames * FRAME * 1000),
        likeness: Math.round(best.likeness * 100) / 100,
        sent: decibels(mean(sent.filter((_, index) => talks[index]))),
        speaking: decibels(mean(later((index) => talks[index]))),
        pause: decibels(mean(later((index) => !talks.slice(index - AFTER, index + 1).some(Boolean)))),
      }
    },
    /**
     * Listens to a user who reads numbers aloud: `before` of them are the countdown, and each one takes so many seconds. Says
     * how loud each number is, and the quiet moments, in dB. Keeps the sound of the numbers for `repeat()`.
     */
    async keep(before, count, seconds) {
      const [, came] = await record((before + count) * seconds + LATE + 0.2)
      const start = Math.round((before * seconds + LATE) * audio.sampleRate)
      kept = audio.createBuffer(1, came.length - start, audio.sampleRate)
      kept.copyToChannel(came.subarray(start), 0)
      const frames = powers(came)
      const at = (values, part) => decibels(values.toSorted((a, b) => a - b)[Math.floor(values.length * part)])
      const [first, size] = [start / audio.sampleRate / FRAME, seconds / FRAME].map(Math.round)
      return {
        // Not the countdown: some read that aloud too. Between two words there is always a quiet moment.
        quiet: at(frames, 0.1),
        // What the loudest 100 ms of a second have. A short word is that long.
        numbers: Array.from({ length: count }, (_, index) => at(frames.slice(first + index * size, first + (index + 1) * size), 0.9)),
      }
    },
    /** Plays it back to where it came from, with its loudest place at a good volume. */
    async repeat() {
      const peak = kept.getChannelData(0).reduce((most, value) => Math.max(most, Math.abs(value)), 0.001)
      const gain = new GainNode(audio, { gain: Math.min(30, 0.7 / peak) })
      const source = new AudioBufferSourceNode(audio, { buffer: kept })
      source.connect(gain).connect(mouth)
      source.start()
      await new Promise((resolve) => (source.onended = resolve))
      gain.disconnect()
      kept = null
    },
  })
}
