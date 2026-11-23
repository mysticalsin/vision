import { describe, expect, it } from 'vitest';
import {
  pictureInPictureBlocked,
  pictureInPictureRefused,
  remotePlaybackBlocked,
  type PictureInPictureLock,
  type RemotePlaybackLock,
} from './media-locks';

/**
 * Measured on Playwright WebKit 27.2 (webkit-2370) and Chromium 156 (chromium-1248), Linux.
 * WebKit has no `disablePictureInPicture` on HTMLVideoElement, no `requestPictureInPicture`,
 * no `document.pictureInPictureEnabled`, and no `webkitSupportsPresentationMode`.
 * `setAttribute('disablePictureInPicture', '')` still creates `disablepictureinpicture=""`.
 * The same WebKit build has no `disableRemotePlayback` and no `remote` on HTMLMediaElement.
 * Chromium reflects both attributes as IDL booleans and exposes both APIs.
 */
const webkitPicture: PictureInPictureLock = {
  disablePictureInPicture: undefined,
  attribute: '',
  requestPictureInPicture: false,
  pictureInPictureEnabled: false,
  webkitPresentationMode: false,
};

const chromiumPicture: PictureInPictureLock = {
  disablePictureInPicture: true,
  attribute: '',
  requestPictureInPicture: true,
  pictureInPictureEnabled: true,
  webkitPresentationMode: false,
};

const webkitRemote: RemotePlaybackLock = {
  disableRemotePlayback: undefined,
  attribute: '',
  remote: false,
};

const chromiumRemote: RemotePlaybackLock = {
  disableRemotePlayback: true,
  attribute: '',
  remote: true,
};

describe('pictureInPictureBlocked', () => {
  it('is blocked on WebKit when the IDL property is missing, the attribute is set, and Picture-in-Picture cannot be entered', () => {
    expect(pictureInPictureBlocked(webkitPicture)).toBe(true);
  });

  it('requires the reflected property when the browser can enter Picture-in-Picture', () => {
    expect(pictureInPictureBlocked(chromiumPicture)).toBe(true);
    expect(
      pictureInPictureBlocked({
        ...webkitPicture,
        requestPictureInPicture: true,
      }),
    ).toBe(false);
  });

  it('does not hold when only the attribute is missing', () => {
    expect(pictureInPictureBlocked({ ...chromiumPicture, attribute: null })).toBe(false);
  });

  it('does not hold when only the reflected property is false', () => {
    expect(pictureInPictureBlocked({ ...chromiumPicture, disablePictureInPicture: false })).toBe(
      false,
    );
  });

  it('does not treat a missing attribute as blocked just because the API is absent', () => {
    expect(pictureInPictureBlocked({ ...webkitPicture, attribute: null })).toBe(false);
  });
});

describe('remotePlaybackBlocked', () => {
  it('is blocked on WebKit when the IDL property is missing, the attribute is set, and remote playback is absent', () => {
    expect(remotePlaybackBlocked(webkitRemote)).toBe(true);
  });

  it('requires the reflected property when the Remote Playback object exists', () => {
    expect(remotePlaybackBlocked(chromiumRemote)).toBe(true);
    expect(remotePlaybackBlocked({ ...webkitRemote, remote: true })).toBe(false);
  });

  it('does not hold when only the attribute is missing', () => {
    expect(remotePlaybackBlocked({ ...chromiumRemote, attribute: null })).toBe(false);
  });

  it('does not hold when only the reflected property is false', () => {
    expect(remotePlaybackBlocked({ ...chromiumRemote, disableRemotePlayback: false })).toBe(false);
  });

  it('does not treat a missing attribute as blocked just because the API is absent', () => {
    expect(remotePlaybackBlocked({ ...webkitRemote, attribute: null })).toBe(false);
  });
});

describe('pictureInPictureRefused', () => {
  it('does not accept NotAllowedError from a call with no user gesture', () => {
    expect(
      pictureInPictureRefused(
        'NotAllowedError',
        'Must be handling a user gesture to show a picture-in-picture window.',
      ),
    ).toBe(false);
  });

  it('accepts InvalidStateError that names disablePictureInPicture', () => {
    expect(
      pictureInPictureRefused(
        'InvalidStateError',
        "Failed to execute 'requestPictureInPicture' on 'HTMLVideoElement': \"disablePictureInPicture\" attribute is present.",
      ),
    ).toBe(true);
  });
});
