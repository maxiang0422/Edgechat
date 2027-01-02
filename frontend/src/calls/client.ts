import { CALL_RING_MS, CALL_STUN, type CallMode, type CallAction } from '../../../shared/voice-call.ts';
import { CAMERA_REQUEST_TIMEOUT_MS, cameraErrorKey, nextFacingMode, requestMediaWithTimeout, videoConstraints, type CameraFacingMode } from './video.ts';

interface CallSession {
  callId: string; roomId: number; callerId: number; calleeId: number; name: string;
  mode: CallMode; video: boolean; callerClient?: string; calleeClient?: string;
}
interface CallEvent extends CallSession {
  type: string; revision: number; expiresAt: number; reason?: string;
  users?: { id: number; name: string }[];
  signal?: { type: 'offer' | 'answer' | 'ice'; sdp?: string; candidate?: RTCIceCandidateInit };
}
export interface CallSnapshot {
  call: CallSession | null; phase: string; muted: boolean; route: string; needsPlay: boolean; duration: number;
  video: boolean; cameraOn: boolean; remoteVideo: boolean; canSwitchCamera: boolean; cameraSwitching: boolean;
}
interface CallApi {
  callConfig(roomId: number): Promise<{ turnAvailable: boolean }>;
  callAction(roomId: number, action: CallAction): Promise<unknown>;
  callIce(roomId: number, callId: string, clientId: string): Promise<{ iceServers: RTCIceServer[] }>;
}
export interface CallMediaRequest { audio: boolean; video: boolean; facingMode: CameraFacingMode; exact: boolean }
interface CallClientOptions {
  api: CallApi; userId: number; onChange(state: CallSnapshot): void; onError(error: Error): void;
  getMedia?: (request: CallMediaRequest) => Promise<MediaStream>;
  listDevices?: () => Promise<MediaDeviceInfo[]>;
  createPeer?: (config: RTCConfiguration) => RTCPeerConnection;
  createAudio?: () => HTMLAudioElement; createStream?: () => MediaStream; clientId?: string;
}

export function createVoiceCallClient({ api, userId, onChange, onError,
  getMedia = request => navigator.mediaDevices.getUserMedia({
    audio: request.audio ? { echoCancellation: true, noiseSuppression: true } : false,
    video: request.video ? videoConstraints(request.facingMode, request.exact) : false
  }),
  listDevices = () => (navigator.mediaDevices?.enumerateDevices ? navigator.mediaDevices.enumerateDevices() : Promise.resolve([])),
  createPeer = config => new RTCPeerConnection(config),
  createAudio = () => new Audio(),
  createStream = () => new MediaStream(),
  clientId = crypto.randomUUID() }: CallClientOptions) {
  let call: CallSession | null = null;
  let peer: RTCPeerConnection | null = null;
  let stream: MediaStream | null = null;
  let audio: HTMLAudioElement | null = null;
  let generation = 0;
  let revision = 0;
  let candidates: RTCIceCandidateInit[] = [];
  let fallbackTimer: ReturnType<typeof setTimeout>;
  let ringTimer: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval>;
  let clock: ReturnType<typeof setInterval>;
  let connectedAt = 0;
  let turnAvailable = false;
  let eventQueue = Promise.resolve();
  let actionQueue = Promise.resolve();
  let phase = 'idle';
  let muted = false;
  let route = '';
  let needsPlay = false;
  // Video call state. The camera is off until a video call starts; the
  // local stream object stays the same for the whole call, camera tracks
  // are added to / removed from it, so the self-view keeps working.
  let facingMode: CameraFacingMode = 'user';
  let videoSender: RTCRtpSender | null = null;
  let remoteStream: MediaStream | null = null;
  let remoteVideoTrack: MediaStreamTrack | null = null;
  let remoteVideo = false;
  let canSwitchCamera = false;
  let cameraSwitching = false;
  const isCameraOn = () => Boolean(stream?.getVideoTracks?.().some(track => track.readyState === 'live'));
  const change = () => onChange({ call, phase, muted, route, needsPlay,
    duration: connectedAt ? Math.floor((Date.now() - connectedAt) / 1000) : 0,
    video: call?.video === true, cameraOn: isCameraOn(), remoteVideo, canSwitchCamera, cameraSwitching });
  const action = (type: string, extra: Partial<CallAction> = {}) => {
    if (!call) return Promise.reject(new Error('call.ended'));
    const roomId = call.roomId;
    const payload = { type, callId: call.callId, clientId, ...extra };
    const pending = actionQueue.then(() => api.callAction(roomId, payload)).catch(error => {
      // 重协商已推进时，旧候选/SDP 只需丢弃，不能把新连接一起挂断。
      if (['ice', 'offer', 'answer'].includes(type) && error.status === 409 && error.rawMessage === '通话协商已更新') return;
      throw error;
    });
    actionQueue = pending.catch(() => {});
    return pending;
  };
  function closePeer() {
    clearTimeout(fallbackTimer);
    if (peer) { peer.onicecandidate = null; peer.onconnectionstatechange = null; peer.ontrack = null; peer.close(); }
    peer = null;
    candidates = [];
    videoSender = null;
    remoteVideoTrack = null;
    remoteVideo = false;
    const remote = remoteStream;
    if (remote) remote.getTracks().forEach(track => { remote.removeTrack(track); });
    if (audio) { audio.pause(); audio.srcObject = null; }
    audio = null;
  }
  function reset() {
    generation++;
    clearTimeout(ringTimer);
    clearInterval(heartbeat);
    clearInterval(clock);
    closePeer();
    stream?.getTracks().forEach(track => { track.stop(); });
    stream = null;
    call = null;
    revision = 0;
    phase = 'idle';
    route = '';
    muted = false;
    connectedAt = 0;
    needsPlay = false;
    facingMode = 'user';
    canSwitchCamera = false;
    cameraSwitching = false;
    change();
  }
  async function hangup() {
    const pending = call ? action(userId !== call.callerId && !call.calleeClient ? 'reject' : 'hangup') : Promise.resolve();
    reset();
    await pending.catch(() => {});
  }
  async function fail(error) {
    onError(error);
    await hangup();
  }
  async function acquireMedia(epoch, withVideo) {
    let media: MediaStream;
    try {
      media = withVideo
        ? await requestMediaWithTimeout(() => getMedia({ audio: true, video: true, facingMode, exact: false }), CAMERA_REQUEST_TIMEOUT_MS)
        : await getMedia({ audio: true, video: false, facingMode, exact: false });
    } catch (error) {
      if (withVideo) throw new Error(cameraErrorKey(error, facingMode));
      throw error;
    }
    // 用户可在授权弹窗仍打开时取消，迟到的媒体流不能留在后台采集。
    if (epoch !== generation) { media.getTracks().forEach(track => { track.stop(); }); return false; }
    stream = media;
    return true;
  }
  async function refreshCanSwitchCamera() {
    try {
      const devices = await listDevices();
      canSwitchCamera = devices.filter(device => device.kind === 'videoinput').length > 1;
    } catch { canSwitchCamera = false; }
    change();
  }
  function startTimers() {
    clearTimeout(ringTimer);
    if (phase === 'calling') ringTimer = setTimeout(() => { void fail(new Error('call.noAnswer')); }, CALL_RING_MS);
    heartbeat = setInterval(() => { void action('heartbeat').catch(fail); }, 25_000);
    clock = setInterval(change, 1000);
  }
  async function start(room, mode: CallMode, options: { video?: boolean } = {}) {
    if (call || room.kind !== 'dm' || room.isBlockedByMe) return;
    const withVideo = options.video === true;
    const epoch = ++generation;
    call = { callId: crypto.randomUUID(), roomId: Number(room.id), callerId: userId,
      calleeId: room.otherUser.id, name: room.otherUser.displayName || room.otherUser.username || room.name, mode, video: withVideo };
    phase = 'permission'; change();
    try {
      const config = await api.callConfig(call.roomId);
      if (epoch !== generation) return;
      turnAvailable = config.turnAvailable;
      if (mode === 'relay' && !turnAvailable) throw new Error('call.turnUnavailable');
      if (!await acquireMedia(epoch, withVideo)) return;
      if (withVideo) await refreshCanSwitchCamera();
      phase = 'calling'; change();
      await action('start', { mode, video: withVideo });
      if (epoch === generation) startTimers();
    } catch (error) { if (epoch === generation) await fail(error); }
  }
  async function accept(mode: CallMode) {
    if (phase !== 'incoming') return;
    const epoch = generation;
    const withVideo = call.video === true;
    phase = 'permission'; change();
    try {
      const config = await api.callConfig(call.roomId);
      if (epoch !== generation) return;
      turnAvailable = config.turnAvailable;
      if ((mode === 'relay' || call.mode === 'relay') && !turnAvailable) throw new Error('call.turnUnavailable');
      if (!await acquireMedia(epoch, withVideo)) return;
      if (withVideo) await refreshCanSwitchCamera();
      phase = 'connecting'; change();
      await action('accept', { mode });
      if (epoch === generation) startTimers();
    } catch (error) { if (epoch === generation) await fail(error); }
  }
  async function switchMode(mode: CallMode) {
    if (!call || !['connecting', 'connected'].includes(phase) || call.mode === mode) return;
    if (mode === 'relay' && !turnAvailable) { onError(new Error('call.turnUnavailable')); return; }
    clearTimeout(fallbackTimer);
    await action('restart', { mode }).catch(fail);
  }
  function connectionTimeout() {
    clearTimeout(fallbackTimer);
    fallbackTimer = setTimeout(() => {
      if (call?.mode === 'auto' && turnAvailable) void switchMode('relay');
      else void fail(new Error('call.connectionFailed'));
    }, call?.mode === 'relay' ? 20_000 : 12_000);
  }
  async function negotiate(event: CallEvent) {
    if (event.revision <= revision) return;
    const epoch = generation;
    closePeer();
    revision = event.revision;
    call.mode = event.mode;
    call.callerClient = event.callerClient;
    call.calleeClient = event.calleeClient;
    phase = 'connecting'; route = ''; change();
    clearTimeout(ringTimer);
    let iceServers: RTCIceServer[] = CALL_STUN;
    if (event.mode === 'relay') {
      const config = await api.callIce(call.roomId, call.callId, clientId);
      if (epoch !== generation || event.revision !== revision) return;
      iceServers = config.iceServers;
    }
    const current = createPeer({ iceServers, iceTransportPolicy: event.mode === 'relay' ? 'relay' : 'all' });
    peer = current;
    stream.getTracks().forEach(track => {
      const sender = current.addTrack(track, stream);
      if (track.kind === 'video' && sender) videoSender = sender;
    });
    current.onicecandidate = e => {
      if (peer === current && e.candidate) void action('ice', { revision: event.revision, candidate: e.candidate.toJSON() }).catch(error => {
        if (peer === current) void fail(error);
      });
    };
    current.ontrack = e => {
      if (peer !== current) return;
      if (e.track.kind === 'video') {
        if (!remoteStream) remoteStream = createStream();
        remoteStream.addTrack(e.track);
        remoteVideoTrack = e.track;
        const updateRemoteVideo = () => {
          if (remoteVideoTrack !== e.track) return;
          remoteVideo = !e.track.muted && e.track.readyState === 'live';
          change();
        };
        e.track.onmute = updateRemoteVideo;
        e.track.onunmute = updateRemoteVideo;
        e.track.onended = () => {
          if (remoteVideoTrack !== e.track) return;
          remoteVideoTrack = null;
          remoteVideo = false;
          change();
        };
        updateRemoteVideo();
        return;
      }
      audio = createAudio();
      audio.autoplay = true;
      audio.srcObject = e.streams[0] || new MediaStream([e.track]);
      void audio.play().catch(() => { needsPlay = true; change(); });
    };
    current.onconnectionstatechange = () => {
      if (peer !== current) return;
      if (current.connectionState === 'connected') {
        clearTimeout(fallbackTimer);
        phase = 'connected';
        if (!connectedAt) connectedAt = Date.now();
        route = event.mode === 'relay' ? 'TURN' : 'P2P'; change();
      } else if (['failed', 'disconnected'].includes(current.connectionState)) {
        phase = 'connecting'; change(); connectionTimeout();
      }
    };
    connectionTimeout();
    if (userId === call.callerId) {
      await current.setLocalDescription(await current.createOffer());
      if (peer === current) await action('offer', { revision, sdp: current.localDescription.sdp });
    }
  }
  async function handleEvent(event: CallEvent) {
    if (event.type === 'call_invite') {
      if (event.calleeId !== userId || event.expiresAt <= Date.now()) return;
      if (call) {
        if (call.callId !== event.callId) {
          await api.callAction(event.roomId, { type: 'reject', callId: event.callId, clientId });
        }
        return;
      }
      generation++;
      call = { ...event, name: event.users?.find(user => user.id === event.callerId)?.name || '' };
      phase = 'incoming'; change();
      ringTimer = setTimeout(reset, Math.max(0, event.expiresAt - Date.now()));
      return;
    }
    if (!call || event.callId !== call.callId) return;
    if (event.type === 'call_ended') {
      if (event.reason === 'rejected') onError(new Error('call.rejected'));
      if (event.reason === 'timeout') onError(new Error('call.noAnswer'));
      if (event.reason === 'limit') onError(new Error('call.limit'));
      reset(); return;
    }
    if (event.type === 'call_negotiate') {
      if ((userId === event.callerId ? event.callerClient : event.calleeClient) !== clientId) { reset(); return; }
      await negotiate(event); return;
    }
    if (event.type !== 'call_signal' || !peer || event.revision !== revision) return;
    const signal = event.signal;
    const current = peer;
    if (signal.type === 'ice') {
      if (current.remoteDescription) await current.addIceCandidate(signal.candidate);
      else candidates.push(signal.candidate);
      return;
    }
    await current.setRemoteDescription({ type: signal.type, sdp: signal.sdp });
    if (peer !== current) return;
    for (const candidate of candidates) await current.addIceCandidate(candidate);
    candidates = [];
    if (signal.type === 'offer') {
      const answer = await current.createAnswer();
      if (peer !== current) return;
      await current.setLocalDescription(answer);
      if (peer === current) await action('answer', { revision, sdp: current.localDescription.sdp });
    }
  }
  function receive(event: CallEvent) {
    const epoch = generation;
    eventQueue = eventQueue.then(() => handleEvent(event)).catch(error => {
      if (epoch === generation) return fail(error);
    });
    return eventQueue;
  }
  function toggleMute() {
    muted = !muted;
    stream?.getAudioTracks().forEach(track => { track.enabled = !muted; }); change();
  }
  async function play() {
    try { await audio?.play(); needsPlay = false; change(); }
    catch { onError(new Error('call.playFailed')); }
  }
  // Acquires a video-only track for toggling the camera on or switching
  // it. Returns null when the call ended while waiting (tracks stopped).
  // Throws the raw browser error so the caller can tell a missing rear
  // camera (OverconstrainedError) apart from a timeout or denial.
  async function acquireVideoTrack(epoch, mode: CameraFacingMode, exact: boolean): Promise<MediaStreamTrack | null> {
    const media = await requestMediaWithTimeout(() => getMedia({ audio: false, video: true, facingMode: mode, exact }), CAMERA_REQUEST_TIMEOUT_MS);
    if (epoch !== generation) { media.getTracks().forEach(track => { track.stop(); }); return null; }
    const track = media.getVideoTracks()[0];
    if (!track) { media.getTracks().forEach(track => { track.stop(); }); throw new Error('call.cameraUnavailable'); }
    return track;
  }
  async function toggleCamera() {
    if (!call?.video || !['connecting', 'connected'].includes(phase) || cameraSwitching) return;
    const current = stream?.getVideoTracks()[0];
    if (current) {
      cameraSwitching = true; change();
      try {
        if (videoSender) await videoSender.replaceTrack(null);
        current.stop();
        stream?.removeTrack(current);
      } catch { onError(new Error('call.cameraUnavailable')); }
      cameraSwitching = false; change();
      return;
    }
    cameraSwitching = true; change();
    const epoch = generation;
    try {
      const track = await acquireVideoTrack(epoch, facingMode, false);
      if (!track) { cameraSwitching = false; change(); return; }
      if (videoSender) await videoSender.replaceTrack(track);
      stream?.addTrack(track);
      cameraSwitching = false; change();
    } catch (error) {
      cameraSwitching = false;
      onError(new Error(cameraErrorKey(error, facingMode)));
      change();
    }
  }
  async function switchCamera() {
    if (!call?.video || !canSwitchCamera || cameraSwitching) return;
    const current = stream?.getVideoTracks()[0];
    if (!current) {
      // 摄像头未开启时只记住偏好，下次开启时用它。
      facingMode = nextFacingMode(facingMode);
      change();
      return;
    }
    cameraSwitching = true; change();
    const next = nextFacingMode(facingMode);
    const epoch = generation;
    try {
      current.stop();
      stream?.removeTrack(current);
      let track: MediaStreamTrack | null = null;
      let switched = false;
      try {
        track = await acquireVideoTrack(epoch, next, true);
        switched = true;
      } catch (error) {
        if (error instanceof Error && error.name === 'OverconstrainedError') {
          // 对面没有这个摄像头：回退到一直在用的那个，并告诉用户。
          track = await acquireVideoTrack(epoch, facingMode, false);
          if (track && epoch === generation) onError(new Error(next === 'environment' ? 'call.noRearCamera' : 'call.noFrontCamera'));
        } else throw error;
      }
      if (!track) { cameraSwitching = false; change(); return; }
      if (videoSender) await videoSender.replaceTrack(track);
      stream?.addTrack(track);
      if (switched) facingMode = next;
      cameraSwitching = false; change();
    } catch (error) {
      cameraSwitching = false;
      onError(new Error(cameraErrorKey(error, facingMode)));
      change();
    }
  }
  function getLocalStream() { return stream; }
  function getRemoteStream() { return remoteStream; }
  return { start, accept, hangup, switchMode, receive, toggleMute, play, reset, toggleCamera, switchCamera, getLocalStream, getRemoteStream };
}
