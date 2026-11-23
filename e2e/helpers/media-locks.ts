/**
 * Whether a video element can be taken out of the player.
 * The player e2e reads these off the live element. The predicate stays free of the DOM
 * so the WebKit snapshot can be checked without a browser.
 */

/** What one video element exposes for Picture-in-Picture. */
export interface PictureInPictureLock {
  /** `HTMLVideoElement.disablePictureInPicture`. Undefined when the IDL property does not exist. */
  disablePictureInPicture: boolean | undefined;
  /** `getAttribute('disablepictureinpicture')`. `''` when the boolean attribute is set. */
  attribute: string | null;
  /** `typeof video.requestPictureInPicture === 'function'`. */
  requestPictureInPicture: boolean;
  /** `'pictureInPictureEnabled' in document`. */
  pictureInPictureEnabled: boolean;
  /** `webkitSupportsPresentationMode('picture-in-picture')` returned true. */
  webkitPresentationMode: boolean;
}

/** What one media element exposes for remote playback. */
export interface RemotePlaybackLock {
  /** `HTMLMediaElement.disableRemotePlayback`. Undefined when the IDL property does not exist. */
  disableRemotePlayback: boolean | undefined;
  /** `getAttribute('disableremoteplayback')`. `''` when the boolean attribute is set. */
  attribute: string | null;
  /** `'remote' in video`, the Remote Playback object. */
  remote: boolean;
}

/**
 * True when this video cannot enter Picture-in-Picture.
 *
 * The boolean attribute is required either way. Chromium reflects it, so
 * `disablePictureInPicture` is true and `requestPictureInPicture` exists: the reflected
 * property has to be true. Playwright WebKit 27.2 (webkit-2370) does not implement the
 * IDL property (`disablePictureInPicture` is undefined) and does not expose
 * `requestPictureInPicture`, `document.pictureInPictureEnabled`, or
 * `webkitSupportsPresentationMode`. The attribute is still set, and there is no API that
 * can enter Picture-in-Picture. An attribute alone is not enough when an entry API exists.
 */
export function pictureInPictureBlocked(lock: PictureInPictureLock): boolean {
  if (lock.attribute !== '') return false;
  const canEnter =
    lock.requestPictureInPicture || lock.pictureInPictureEnabled || lock.webkitPresentationMode;
  if (canEnter || lock.disablePictureInPicture !== undefined) {
    return lock.disablePictureInPicture === true;
  }
  return true;
}

/**
 * True when this video cannot be played on a remote device.
 * Same split as Picture-in-Picture: Chromium reflects `disableRemotePlayback` and exposes
 * `video.remote`. WebKit 27.2 has neither, and the `disableremoteplayback` attribute is set.
 */
export function remotePlaybackBlocked(lock: RemotePlaybackLock): boolean {
  if (lock.attribute !== '') return false;
  if (lock.remote || lock.disableRemotePlayback !== undefined) {
    return lock.disableRemotePlayback === true;
  }
  return true;
}

/** True when a requestPictureInPicture rejection is the disable attribute, not a missing gesture. */
export function pictureInPictureRefused(name: string, message: string): boolean {
  return name === 'InvalidStateError' && message.includes('disablePictureInPicture');
}
