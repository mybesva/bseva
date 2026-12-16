"""Generate the B-Seva notification sounds (original, synthesised; no third-party audio).

    python3 apps/mobile/scripts/generate-notification-sounds.py

Writes 16-bit 44.1 kHz mono WAV files into apps/mobile/assets/sounds/ and apps/admin-mobile/assets/sounds/.
iOS plays .wav from the app bundle (must be under 30 s); Android plays them from res/raw via the channel.

  bseva_bell.wav         everyday updates: one soft temple-bell strike
  bseva_new_booking.wav  pujari: new booking request, two bright bell strikes (needs attention)
  bseva_arrived.wav      customer: pujari has arrived, a rising three-bell chime with a long ring
"""
from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

RATE = 44100
ROOT = Path(__file__).resolve().parents[1]
OUT_DIRS = [ROOT / "assets" / "sounds", ROOT.parent / "admin-mobile" / "assets" / "sounds"]

# Brass temple-bell partials: (frequency ratio, relative level, decay seconds).
BELL = [(1.0, 1.0, 1.6), (2.0, 0.55, 1.1), (2.76, 0.42, 0.8), (5.40, 0.22, 0.45), (8.93, 0.10, 0.25)]


def strike(freq: float, seconds: float, level: float = 1.0) -> np.ndarray:
    t = np.arange(int(RATE * seconds)) / RATE
    out = np.zeros_like(t)
    for ratio, amp, decay in BELL:
        # A tiny detune per partial gives the slow "wah" beating of a real bell.
        f = freq * ratio
        out += amp * np.exp(-t / decay) * (np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * (f + 1.3) * t))
    attack = np.minimum(1.0, t / 0.004)  # 4 ms attack: no click
    return level * out * attack


def mix(length_s: float, hits: list[tuple[float, float, float, float]]) -> np.ndarray:
    """hits: (start_s, freq, ring_s, level)."""
    buf = np.zeros(int(RATE * length_s))
    for start, freq, ring, level in hits:
        s = strike(freq, ring, level)
        i = int(RATE * start)
        n = min(len(s), len(buf) - i)
        buf[i : i + n] += s[:n]
    fade = int(RATE * 0.15)
    buf[-fade:] *= np.linspace(1.0, 0.0, fade)
    return buf / np.max(np.abs(buf)) * 0.85


def write(name: str, samples: np.ndarray) -> None:
    pcm = (samples * 32767).astype("<i2").tobytes()
    for d in OUT_DIRS:
        d.mkdir(parents=True, exist_ok=True)
        with wave.open(str(d / name), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(pcm)


def main() -> None:
    # G5 single strike.
    write("bseva_bell.wav", mix(1.6, [(0.0, 784.0, 1.6, 1.0)]))
    # Two quick bright strikes (B5, B5), easy to notice on a busy road.
    write("bseva_new_booking.wav", mix(1.9, [(0.0, 987.8, 1.9, 1.0), (0.32, 987.8, 1.6, 0.9)]))
    # Rising C5-E5-G5 then a lower C5 ring that lingers: "someone is at the door".
    write(
        "bseva_arrived.wav",
        mix(2.8, [(0.0, 523.3, 2.8, 0.8), (0.22, 659.3, 2.6, 0.85), (0.44, 784.0, 2.4, 0.95), (0.9, 523.3, 1.9, 0.7)]),
    )


if __name__ == "__main__":
    main()
