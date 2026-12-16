"""Which B-Seva sound a push notification plays.

The mobile apps bundle three sounds (apps/mobile/assets/sounds) and create one Android channel per sound
(apps/*/src/services/notificationChannels.ts). Android plays the channel's sound, iOS plays the file named in
aps.sound, so every push carries both. Keep the ids here in step with the apps.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping


@dataclass(frozen=True)
class Sound:
    key: str
    file: str  # iOS bundle file name
    channel_id: str  # Android notification channel

    @property
    def android_name(self) -> str:
        return self.file.rsplit(".", 1)[0]


BELL = Sound("bell", "bseva_bell.wav", "bseva_general")
NEW_BOOKING = Sound("new_booking", "bseva_new_booking.wav", "bseva_new_booking")
ARRIVED = Sound("arrived", "bseva_arrived.wav", "bseva_arrival")

SOUNDS = {s.key: s for s in (BELL, NEW_BOOKING, ARRIVED)}
_BY_CATEGORY = {"pujari_arrived": ARRIVED}


def sound_for(data: Mapping[str, Any] | None) -> Sound:
    """An explicit data["sound"] wins, then the category, then the everyday bell."""
    data = data or {}
    explicit = SOUNDS.get(str(data.get("sound") or "").strip())
    if explicit:
        return explicit
    return _BY_CATEGORY.get(str(data.get("category") or "").strip(), BELL)
