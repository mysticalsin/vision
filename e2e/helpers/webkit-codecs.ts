/** The fixture and the production renditions: H.264 High + AAC-LC in MPEG-TS. */
export const PRODUCTION_CODEC = 'video/mp4; codecs="avc1.640016,mp4a.40.2"';

export interface WebKitCodecProbe {
  /** `HTMLMediaElement.canPlayType` for {@link PRODUCTION_CODEC}. */
  canPlayType: string;
  /** `MediaSource` or `ManagedMediaSource.isTypeSupported` for the same string. */
  mseSupported: boolean;
}

/**
 * `null` when Playwright WebKit can play the production codec. A string when it cannot: that string is the
 * preflight failure, and it names the commands that install the host libraries WebKit decodes with.
 */
export function webkitCodecFailure(probe: WebKitCodecProbe): string | null {
  const playable =
    probe.canPlayType === 'probably' || probe.canPlayType === 'maybe' || probe.mseSupported;
  if (playable) return null;
  return [
    'WebKit cannot play the library video (H.264 High / AAC-LC, avc1.640016,mp4a.40.2).',
    "Playwright's Linux WebKit decodes MPEG-TS through the host GStreamer plugins.",
    'Install the browser system libraries and those plugins, then retry:',
    '',
    'npx playwright install-deps webkit',
    'sudo apt-get install -y gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad',
  ].join('\n');
}
