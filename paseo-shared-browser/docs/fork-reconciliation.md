# Upstream review sequence

The interaction PR carries natural mouse, touch and keyboard input plus viewer-expiry recovery.
Display controls follow separately, then optional Xvfb with an environment opt-out.
Transport defaults, caching, the agent device tool and encoded video are coordinated in #275.

The streaming branch merges those prerequisite branches while preserving its existing
video, Android presentation and human-input work. No changes to the Paseo app are included here.

The manifest requires Paseo ^0.13.0 || ^0.14.0 || ^0.15.0 || ^0.16.0 || ^0.17.0 || ^0.18.0.
Older runtime combinations and wide/compact visual acceptance still need qualification.
