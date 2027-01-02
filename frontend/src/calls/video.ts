/**
 * Camera helpers for 1:1 video calls (ported from the zchat video call).
 *
 * A video call is a voice call with a camera track on the same P2P
 * connection: the caller starts with video, the callee is invited with
 * the call's `video` flag and acquires a camera when accepting. The
 * camera can be toggled and switched front/rear mid-call with
 * `RTCRtpSender.replaceTrack`, so no renegotiation is needed.
 */

/** Which physical camera the local video uses. */
export type CameraFacingMode = 'user' | 'environment';

export function nextFacingMode(mode: CameraFacingMode): CameraFacingMode {
  return mode === 'user' ? 'environment' : 'user';
}

/**
 * How long to wait for the browser to answer a camera request before
 * giving up. A getUserMedia promise can hang forever when there is no
 * camera or the permission prompt is never answered, which leaves the
 * video button stuck disabled with no error. Thirty seconds is long
 * enough for a person to find and tap Allow, and short enough that a
 * hung request recovers instead of wedging the button.
 */
export const CAMERA_REQUEST_TIMEOUT_MS = 30_000;

/**
 * A media request with a timeout. Rejects with a TimeoutError when the
 * browser does not answer in time. If the request only settles after
 * the timeout fired, its tracks are stopped so nothing publishes
 * behind the caller's back.
 */
export async function requestMediaWithTimeout(
  request: () => Promise<MediaStream>,
  timeoutMs: number = CAMERA_REQUEST_TIMEOUT_MS
): Promise<MediaStream> {
  const pending = request();
  let timedOut = false;
  void pending.then(
    media => { if (timedOut) media.getTracks().forEach(track => { track.stop(); }); },
    () => {}
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      const err = new Error('Camera request timed out');
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([pending, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Video constraints for a facing mode. `exact` asks for that camera or
 * fails with OverconstrainedError (used by the switch button, so a
 * missing rear camera can fall back to the working one); otherwise the
 * mode is only preferred.
 */
export function videoConstraints(facingMode: CameraFacingMode, exact: boolean): MediaTrackConstraints {
  return {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    facingMode: exact ? { exact: facingMode } : { ideal: facingMode }
  };
}

/** Normalize a camera failure to a `call.*` i18n key for the error toast. */
export function cameraErrorKey(err: unknown, facingMode: CameraFacingMode): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError') return 'call.cameraTimeout';
    if (err.name === 'NotAllowedError') return 'call.cameraDenied';
    if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') {
      return facingMode === 'environment' ? 'call.noRearCamera' : 'call.noFrontCamera';
    }
  }
  return 'call.cameraUnavailable';
}
