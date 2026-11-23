# Contract: playback capability gate

Withdrawn. Playwright WebKit 27.2 (`webkit-2370`) with the host media libraries reports Media Source support for the library fixture codecs and plays the video. The skip never fired on that build, including CI, so the gate and its helper were removed. Watching checks run in Chromium and WebKit.

The earlier reading that every codec was unsupported was this machine before those libraries were installed. It is not the CI WebKit build.
