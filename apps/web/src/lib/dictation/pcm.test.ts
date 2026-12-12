import { describe, expect, it } from 'vite-plus/test'
import { levelOf, pcmBase64, pcmChunker } from './pcm'

describe('pcmChunker', () => {
  it('packs 16 kHz floats into tenth-of-a-second 16-bit chunks and flushes the rest', () => {
    const out: Int16Array[] = []
    const pack = pcmChunker(16_000, (p) => out.push(p))
    for (let i = 0; i < 30; i++) pack.push(new Float32Array(128).fill(0.5))
    expect(out.map((p) => p.length)).toEqual([1600, 1600])
    expect(out[0]![0]).toBe(Math.trunc(0.5 * 0x7fff))
    pack.flush()
    expect(out.map((p) => p.length)).toEqual([1600, 1600, 640])
    pack.flush()
    expect(out).toHaveLength(3)
  })
  it('clamps samples past full scale', () => {
    const out: Int16Array[] = []
    const pack = pcmChunker(16_000, (p) => out.push(p), 2)
    pack.push(new Float32Array([2, -2]))
    expect(Array.from(out[0]!)).toEqual([32767, -32768])
  })
  it('averages a 48 kHz microphone down to 16 kHz', () => {
    const out: Int16Array[] = []
    const pack = pcmChunker(48_000, (p) => out.push(p))
    for (let i = 0; i < 375; i++) pack.push(new Float32Array(128).fill(0.25))
    // One second in: one second out.
    expect(out.reduce((n, p) => n + p.length, 0)).toBe(16_000)
    expect(out[0]![100]).toBe(Math.trunc(0.25 * 0x7fff))
  })
  it('keeps the length right for 44.1 kHz, which is no whole multiple', () => {
    let frames = 0
    const pack = pcmChunker(44_100, (p) => (frames += p.length))
    for (let i = 0; i < 345; i++) pack.push(new Float32Array(128))
    pack.flush()
    expect(Math.abs(frames - Math.round((345 * 128 * 16_000) / 44_100))).toBeLessThanOrEqual(1)
  })
})

describe('levelOf', () => {
  it('is near zero for a quiet room and in the upper half for speech', () => {
    expect(levelOf(new Float32Array(256).fill(0.001))).toBeLessThan(0.1)
    expect(levelOf(new Float32Array(256).fill(0.1))).toBeGreaterThan(0.5)
    expect(levelOf(new Float32Array(256).fill(1))).toBe(1)
    expect(levelOf(new Float32Array(0))).toBe(0)
  })
})

describe('pcmBase64', () => {
  it('is the little-endian bytes in base64', () => {
    expect(pcmBase64(new Int16Array([1, -2]))).toBe(btoa(String.fromCharCode(1, 0, 0xfe, 0xff)))
  })
})
