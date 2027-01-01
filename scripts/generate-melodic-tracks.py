#!/usr/bin/env python3
"""Compose ORIGINAL melodic background tracks (anime-rock/pop spirit).

No existing song is copied: melodies/chord progressions below were written
for this app. Synthesized with numpy (lead, piano, bass, drums, strings pad),
echo wrapped around the loop point so the MP3 loops seamlessly.
Output: public/audio/melodic-*.mp3 (~77s, 128kbps).
"""
import subprocess, sys
import numpy as np

SR = 44100

def freq(midi): return 440.0 * 2 ** ((midi - 69) / 12)

def add(buf, sig, start):
    """Add sig at sample start, wrapping around the loop end."""
    n = len(buf); i = int(start) % n
    end = i + len(sig)
    if end <= n:
        buf[i:end] += sig
    else:
        buf[i:] += sig[:n - i]
        buf[:end - n] += sig[n - i:]

def env(n, attack, decay_tau, sr=SR):
    t = np.arange(n) / sr
    a = np.minimum(1.0, t / max(attack, 1e-4))
    return a * np.exp(-t / decay_tau)

def lead_note(midi, dur, gain=0.30):
    n = int(dur * SR); t = np.arange(n) / SR; f = freq(midi)
    vib = 1 + 0.004 * np.sin(2 * np.pi * 5.5 * t) * np.minimum(1, t / 0.25)
    ph = 2 * np.pi * f * np.cumsum(vib) / SR
    sig = np.sin(ph) + 0.35 * np.sin(2 * ph) + 0.12 * np.sin(3 * ph)
    e = np.minimum(1, t / 0.02) * np.exp(-t / (dur * 1.4))
    e[-int(0.03 * SR):] *= np.linspace(1, 0, int(0.03 * SR))
    return gain * sig * e

def piano_note(midi, dur, gain=0.16):
    n = int(dur * SR); t = np.arange(n) / SR; f = freq(midi)
    sig = sum((1.0 / k) * np.sin(2 * np.pi * f * k * t) for k in (1, 2, 3, 4))
    return gain * sig * env(n, 0.004, 0.55)

def bass_note(midi, dur, gain=0.34):
    n = int(dur * SR); t = np.arange(n) / SR; f = freq(midi)
    sig = np.sin(2 * np.pi * f * t) + 0.4 * np.sin(4 * np.pi * f * t)
    e = np.minimum(1, t / 0.01) * np.exp(-t / (dur * 1.2))
    return gain * sig * e

def pad_chord(midis, dur, gain=0.05):
    n = int(dur * SR); t = np.arange(n) / SR; sig = np.zeros(n)
    for m in midis:
        f = freq(m)
        for det in (-4, 0, 4):  # cents detune = string ensemble feel
            ff = f * 2 ** (det / 1200)
            sig += sum((1.0 / k) * np.sin(2 * np.pi * ff * k * t) for k in (1, 2, 3))
    e = np.minimum(1, t / 0.6) * np.minimum(1, (dur - t) / 0.6)
    return gain * sig * np.clip(e, 0, 1)

rng = np.random.default_rng(7)
def kick(gain=0.55):
    n = int(0.16 * SR); t = np.arange(n) / SR
    f = 130 * np.exp(-t / 0.05) + 45
    return gain * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t / 0.07)

def snare(gain=0.30):
    n = int(0.14 * SR); t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = np.diff(np.concatenate([[0], noise]))  # crude highpass
    return gain * noise * np.exp(-t / 0.045)

def hat(gain=0.10, open_hat=False):
    dur = 0.18 if open_hat else 0.045
    n = int(dur * SR); t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = np.diff(np.concatenate([[0], noise]))
    return gain * noise * np.exp(-t / (0.07 if open_hat else 0.018))

# Chord = (root_midi_bass, [pad/piano chord tones])
# Track definitions: 32 bars, progression of 8 bars repeated with melody A/A'/B/A'
TRACKS = [
    dict(
        file="melodic-bay-len.mp3", bpm=152,
        # D major uplifting: D A Bm G | D A G A (original progression use)
        chords=[(38,[62,66,69]),(33,[61,64,69]),(35,[62,66,71]),(31,[59,62,67]),
                (38,[62,66,69]),(33,[61,64,69]),(31,[59,62,67]),(33,[61,64,69])],
        # melody per 8 bars: list of (beat_offset_in_bar_cycle, midi, beats)
        melody=[(0,74,1),(1,78,1),(2,81,1.5),(3.5,78,0.5),(4,76,1),(5,73,1),(6,74,2),
                (8,71,1),(9,74,1),(10,78,1.5),(11.5,74,0.5),(12,71,1),(13,69,1),(14,71,2),
                (16,74,1),(17,78,1),(18,81,1),(19,83,1),(20,81,1.5),(21.5,78,0.5),(22,76,1),(23,74,1),
                (24,71,1),(25,74,1),(26,76,1.5),(27.5,73,0.5),(28,74,4)],
        melody_b=[(0,86,1),(1,83,1),(2,81,1.5),(3.5,83,0.5),(4,86,1),(5,83,1),(6,81,2),
                  (8,78,1),(9,81,1),(10,83,1.5),(11.5,81,0.5),(12,78,1),(13,76,1),(14,78,2),
                  (16,81,1),(17,83,1),(18,86,1),(19,88,1),(20,86,1.5),(21.5,83,0.5),(22,81,1),(23,78,1),
                  (24,76,1),(25,78,1),(26,81,2),(28,74,4)],
    ),
    dict(
        file="melodic-binh-minh.mp3", bpm=138,
        # C major bright: C G Am F
        chords=[(36,[60,64,67]),(31,[59,62,67]),(33,[60,64,69]),(29,[60,65,69]),
                (36,[60,64,67]),(31,[59,62,67]),(29,[60,65,69]),(31,[59,62,67])],
        melody=[(0,72,1),(1,76,1),(2,79,1.5),(3.5,76,0.5),(4,74,1),(5,71,1),(6,72,2),
                (8,69,1),(9,72,1),(10,76,1.5),(11.5,72,0.5),(12,69,1),(13,67,1),(14,69,2),
                (16,72,1),(17,76,1),(18,79,1),(19,81,1),(20,79,1.5),(21.5,76,0.5),(22,74,1),(23,72,1),
                (24,69,1),(25,72,1),(26,74,1.5),(27.5,71,0.5),(28,72,4)],
        melody_b=[(0,84,1),(1,81,1),(2,79,1.5),(3.5,81,0.5),(4,84,1),(5,81,1),(6,79,2),
                  (8,76,1),(9,79,1),(10,81,1.5),(11.5,79,0.5),(12,76,1),(13,74,1),(14,76,2),
                  (16,79,1),(17,81,1),(18,84,1),(19,86,1),(20,84,1.5),(21.5,81,0.5),(22,79,1),(23,76,1),
                  (24,74,1),(25,76,1),(26,79,2),(28,72,4)],
    ),
    dict(
        file="melodic-duong-ve.mp3", bpm=128,
        # A minor hopeful: Am F C G
        chords=[(33,[57,60,64]),(29,[57,60,65]),(36,[60,64,67]),(31,[59,62,67]),
                (33,[57,60,64]),(29,[57,60,65]),(31,[59,62,67]),(33,[57,60,64])],
        melody=[(0,69,1.5),(1.5,72,0.5),(2,76,1),(3,74,1),(4,72,1.5),(5.5,71,0.5),(6,69,2),
                (8,65,1.5),(9.5,69,0.5),(10,72,1),(11,71,1),(12,69,1.5),(13.5,67,0.5),(14,65,2),
                (16,72,1.5),(17.5,76,0.5),(18,79,1),(19,76,1),(20,74,1.5),(21.5,71,0.5),(22,72,2),
                (24,74,1),(25,71,1),(26,72,1.5),(27.5,68,0.5),(28,69,4)],
        melody_b=[(0,81,1.5),(1.5,79,0.5),(2,76,1),(3,79,1),(4,81,1.5),(5.5,79,0.5),(6,76,2),
                  (8,77,1.5),(9.5,76,0.5),(10,72,1),(11,76,1),(12,77,1.5),(13.5,74,0.5),(14,72,2),
                  (16,76,1.5),(17.5,79,0.5),(18,84,1),(19,81,1),(20,79,1.5),(21.5,76,0.5),(22,74,2),
                  (24,76,1),(25,74,1),(26,72,1.5),(27.5,71,0.5),(28,69,4)],
    ),
]

def render(tr):
    beat = 60.0 / tr["bpm"]
    bars = 32
    total = int(bars * 4 * beat * SR)
    L = np.zeros(total); R = np.zeros(total)
    def both(sig, at_beat, pan=0.0):
        s = int(at_beat * beat * SR)
        add(L, sig * (1 - max(pan, 0) * 0.6), s)
        add(R, sig * (1 + min(pan, 0) * 0.6), s)
    for bar in range(bars):
        root, tones = tr["chords"][bar % 8]
        b0 = bar * 4
        # strings pad whole bar
        both(pad_chord(tones, 4 * beat), b0)
        # piano arpeggio 8ths
        arp = tones + [tones[1] + 12, tones[2] + 12]
        for i in range(8):
            both(piano_note(arp[i % len(arp)], beat * 0.9, 0.11), b0 + i * 0.5, pan=-0.3 if i % 2 else 0.3)
        # bass driving 8ths, octave bounce
        for i in range(8):
            both(bass_note(root + 12 + (12 if i % 4 == 2 else 0), beat * 0.48, 0.30), b0 + i * 0.5)
        # drums: kick 1, 3, + syncopation; snare 2,4; hats 8ths
        for kb in (0, 2, 3.5):
            both(kick(), b0 + kb)
        for sb in (1, 3):
            both(snare(), b0 + sb)
        for i in range(8):
            both(hat(0.07 if i % 2 else 0.11, open_hat=(i == 7)), b0 + i * 0.5, pan=0.4)
    # melody: A A B A over 4x8 bars
    for section, mel in enumerate([tr["melody"], tr["melody"], tr["melody_b"], tr["melody"]]):
        off = section * 32
        for beat_off, midi, dur_beats in mel:
            both(lead_note(midi, dur_beats * beat * 1.15), off + beat_off)
    # dotted-eighth echo, wrapped for seamless loop
    for ch in (L, R):
        echo = np.roll(ch, int(0.75 * beat * SR)) * 0.18
        ch += echo
    stereo = np.stack([L, R], axis=1)
    peak = np.max(np.abs(stereo))
    stereo *= 0.89 / peak
    rms = float(np.sqrt(np.mean(stereo ** 2)))
    print(f'{tr["file"]}: {total/SR:.1f}s peak_pre={peak:.2f} rms={rms:.3f}')
    pcm = (stereo * 32767).astype(np.int16).tobytes()
    out = f'public/audio/{tr["file"]}'
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR),
                    "-ac", "2", "-i", "-", "-codec:a", "libmp3lame", "-b:a", "128k", out],
                   input=pcm, check=True)

if __name__ == "__main__":
    for tr in TRACKS:
        render(tr)
