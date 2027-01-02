import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import initSqlJs from 'sql.js';
import { createD1Adapter } from './support/d1.js';
import { CAMERA_REQUEST_TIMEOUT_MS, cameraErrorKey, nextFacingMode, requestMediaWithTimeout } from '../frontend/src/calls/video.ts';
import { createVoiceCallClient } from '../frontend/src/calls/client.ts';
import { nextCallState } from '../worker/src/calls/state.ts';
import { VoiceCall } from '../worker/src/do/VoiceCall.ts';
import { createVerifiedPrincipalHeaders } from '../worker/src/verified-identity.js';

const callId = '00000000-0000-0000-0000-000000000001';
const callerClient = '00000000-0000-0000-0000-000000000002';
const calleeClient = '00000000-0000-0000-0000-000000000003';
const room = { id: 4, kind: 'dm', name: 'Bob', otherUser: { id: 2 } };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('camera facing mode toggles between front and rear', () => {
  assert.equal(nextFacingMode('user'), 'environment');
  assert.equal(nextFacingMode('environment'), 'user');
});

test('camera requests wait thirty seconds by default', () => {
  assert.equal(CAMERA_REQUEST_TIMEOUT_MS, 30_000);
});

test('camera errors map to call message keys', () => {
  const timeout = new Error('timed out'); timeout.name = 'TimeoutError';
  assert.equal(cameraErrorKey(timeout, 'user'), 'call.cameraTimeout');
  const denied = new Error('denied'); denied.name = 'NotAllowedError';
  assert.equal(cameraErrorKey(denied, 'user'), 'call.cameraDenied');
  const overconstrained = new Error('no such camera'); overconstrained.name = 'OverconstrainedError';
  assert.equal(cameraErrorKey(overconstrained, 'environment'), 'call.noRearCamera');
  assert.equal(cameraErrorKey(overconstrained, 'user'), 'call.noFrontCamera');
  assert.equal(cameraErrorKey(new Error('boom'), 'user'), 'call.cameraUnavailable');
});

function fakeTrack(kind) {
  return { kind, readyState: 'live', enabled: true, muted: false, stopped: false,
    onmute: null, onunmute: null, onended: null,
    stop() { this.stopped = true; this.readyState = 'ended'; } };
}
function fakeStream(tracks) {
  const list = [...tracks];
  return { getTracks: () => [...list],
    getAudioTracks: () => list.filter(track => track.kind === 'audio'),
    getVideoTracks: () => list.filter(track => track.kind === 'video'),
    addTrack(track) { list.push(track); }, removeTrack(track) { const at = list.indexOf(track); if (at >= 0) list.splice(at, 1); } };
}

function clientHarness(options = {}) {
  const states = [];
  const actions = [];
  const peers = [];
  const errors = [];
  const requests = [];
  const videoInputs = options.videoInputs ?? 2;
  const defaultGetMedia = async request => {
    const tracks = [];
    if (request.audio) tracks.push(fakeTrack('audio'));
    if (request.video) tracks.push(fakeTrack('video'));
    return fakeStream(tracks);
  };
  const getMedia = async request => {
    requests.push(request);
    return (options.getMedia || defaultGetMedia)(request);
  };
  const api = { callConfig: async () => ({ turnAvailable: true }), callIce: async () => ({ iceServers: [{ urls: 'turn:relay' }] }), callAction: async (_id, body) => { actions.push(body); } };
  const createPeer = config => {
    const peer = { config, connectionState: 'new', remoteDescription: null, senders: [],
      addTrack(track) { const sender = { kind: track.kind, track, replaced: [], async replaceTrack(next) { this.track = next; this.replaced.push(next); } }; this.senders.push(sender); return sender; },
      close() { this.closed = true; }, createOffer: async () => ({ type: 'offer', sdp: 'v=0' }), createAnswer: async () => ({ type: 'answer', sdp: 'v=0' }),
      async setLocalDescription(value) { this.localDescription = value; }, async setRemoteDescription(value) { this.remoteDescription = value; }, addIceCandidate: async () => {} };
    peers.push(peer); return peer;
  };
  const remoteStream = fakeStream([]);
  const client = createVoiceCallClient({ api, userId: options.userId ?? 1, clientId: options.clientId ?? callerClient,
    getMedia, createPeer, listDevices: async () => [...Array.from({ length: videoInputs }, () => ({ kind: 'videoinput' })), { kind: 'audioinput' }],
    createStream: () => remoteStream,
    onChange: value => states.push(value), onError: error => errors.push(error) });
  return { client, states, actions, peers, errors, requests, remoteStream };
}

async function connectVideoCall(h) {
  await h.client.start(room, 'auto', { video: true });
  await h.client.receive({ ...h.states.at(-1).call, type: 'call_negotiate', callerClient, calleeClient, revision: 1, mode: 'auto' });
  h.peers[0].connectionState = 'connected'; h.peers[0].onconnectionstatechange();
}

test('video start flags the call, negotiates video, and exposes the remote video', async () => {
  const h = clientHarness();
  try {
    await h.client.start(room, 'auto', { video: true });
    assert.equal(h.requests[0].video, true);
    assert.equal(h.actions.at(-1).video, true);
    assert.equal(h.states.at(-1).video, true);
    assert.equal(h.states.at(-1).cameraOn, true);
    await h.client.receive({ ...h.states.at(-1).call, type: 'call_negotiate', callerClient, calleeClient, revision: 1, mode: 'auto' });
    assert.ok(h.peers[0].senders.some(sender => sender.kind === 'video'));
    const remoteVideo = fakeTrack('video');
    h.peers[0].ontrack({ track: remoteVideo, streams: [] });
    assert.equal(h.states.at(-1).remoteVideo, true);
    assert.ok(h.remoteStream.getTracks().includes(remoteVideo));
    assert.equal(h.client.getRemoteStream(), h.remoteStream);
    assert.equal(h.states.at(-1).canSwitchCamera, true);
    remoteVideo.muted = true; remoteVideo.onmute();
    assert.equal(h.states.at(-1).remoteVideo, false);
    remoteVideo.muted = false; remoteVideo.onunmute();
    assert.equal(h.states.at(-1).remoteVideo, true);
  } finally { h.client.reset(); }
});

test('voice start stays audio-only and never touches the camera', async () => {
  const h = clientHarness();
  try {
    await h.client.start(room, 'auto');
    assert.equal(h.requests[0].video, false);
    assert.equal(h.actions.at(-1).video, false);
    assert.equal(h.states.at(-1).video, false);
    assert.equal(h.states.at(-1).cameraOn, false);
    assert.equal(h.states.at(-1).canSwitchCamera, false);
    await h.client.receive({ ...h.states.at(-1).call, type: 'call_negotiate', callerClient, calleeClient, revision: 1, mode: 'auto' });
    assert.equal(h.peers[0].senders.some(sender => sender.kind === 'video'), false);
  } finally { h.client.reset(); }
});

test('an incoming video invite is accepted with a camera', async () => {
  const h = clientHarness({ userId: 2, clientId: calleeClient });
  try {
    await h.client.receive({ type: 'call_invite', callId, roomId: 4, callerId: 1, calleeId: 2, mode: 'auto', video: true, users: [{ id: 1, name: 'Alice' }], expiresAt: Date.now() + 45_000 });
    assert.equal(h.states.at(-1).phase, 'incoming');
    assert.equal(h.states.at(-1).video, true);
    await h.client.accept('auto');
    assert.equal(h.requests[0].video, true);
    assert.equal(h.states.at(-1).cameraOn, true);
  } finally { h.client.reset(); }
});

test('a hung camera request times out, recovers the button, and stops the late stream', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let resolveMedia;
  const h = clientHarness({ getMedia: () => new Promise(resolve => { resolveMedia = resolve; }) });
  try {
    const pending = h.client.start(room, 'auto', { video: true });
    await flush();
    context.mock.timers.tick(30_000);
    await flush();
    await pending;
    assert.equal(h.errors.at(-1)?.message, 'call.cameraTimeout');
    assert.equal(h.states.at(-1).phase, 'idle');
    assert.equal(h.actions.some(action => action.type === 'start'), false);
    const lateTrack = fakeTrack('video');
    resolveMedia(fakeStream([fakeTrack('audio'), lateTrack]));
    await flush();
    assert.equal(lateTrack.stopped, true);
  } finally { h.client.reset(); }
});

test('camera toggle replaces the track and can turn it back on', async () => {
  const h = clientHarness();
  try {
    await connectVideoCall(h);
    const sender = h.peers[0].senders.find(item => item.kind === 'video');
    const initialVideo = h.client.getLocalStream().getVideoTracks()[0];
    await h.client.toggleCamera();
    assert.deepEqual(sender.replaced, [null]);
    assert.equal(initialVideo.stopped, true);
    assert.equal(h.states.at(-1).cameraOn, false);
    const requestsBefore = h.requests.length;
    await h.client.toggleCamera();
    assert.equal(h.requests.length, requestsBefore + 1);
    assert.equal(h.requests.at(-1).video, true);
    assert.equal(h.requests.at(-1).audio, false);
    const toggledBack = sender.replaced.at(-1);
    assert.notEqual(toggledBack, initialVideo);
    assert.equal(toggledBack.readyState, 'live');
    assert.equal(h.states.at(-1).cameraOn, true);
  } finally { h.client.reset(); }
});

test('switch camera replaces the track with the rear camera', async () => {
  const h = clientHarness();
  try {
    await connectVideoCall(h);
    const sender = h.peers[0].senders.find(item => item.kind === 'video');
    const initialVideo = h.client.getLocalStream().getVideoTracks()[0];
    await h.client.switchCamera();
    assert.equal(h.requests.at(-1).facingMode, 'environment');
    assert.equal(h.requests.at(-1).exact, true);
    assert.equal(initialVideo.stopped, true);
    const switched = sender.replaced.at(-1);
    assert.notEqual(switched, initialVideo);
    assert.equal(switched.readyState, 'live');
    assert.equal(h.states.at(-1).cameraOn, true);
    assert.equal(h.errors.length, 0);
  } finally { h.client.reset(); }
});

test('switch camera falls back to the working camera when the rear one is missing', async () => {
  const rearMissing = new Error('no rear camera'); rearMissing.name = 'OverconstrainedError';
  const h = clientHarness({ getMedia: async request => {
    if (request.video && !request.audio && request.exact && request.facingMode === 'environment') throw rearMissing;
    const tracks = [];
    if (request.audio) tracks.push(fakeTrack('audio'));
    if (request.video) tracks.push(fakeTrack('video'));
    return fakeStream(tracks);
  } });
  try {
    await connectVideoCall(h);
    await h.client.switchCamera();
    assert.equal(h.errors.at(-1)?.message, 'call.noRearCamera');
    assert.equal(h.states.at(-1).cameraOn, true);
    // The preference did not flip: switching again retries the rear
    // camera (exact request) and falls back again.
    const requestsBefore = h.requests.length;
    await h.client.switchCamera();
    assert.equal(h.requests.length, requestsBefore + 2);
    assert.equal(h.requests.at(-2).facingMode, 'environment');
    assert.equal(h.requests.at(-2).exact, true);
    assert.equal(h.states.at(-1).cameraOn, true);
  } finally { h.client.reset(); }
});

test('switch camera with the camera off only remembers the preference', async () => {
  const h = clientHarness();
  try {
    await connectVideoCall(h);
    await h.client.toggleCamera();
    const requestsBefore = h.requests.length;
    await h.client.switchCamera();
    assert.equal(h.requests.length, requestsBefore);
    await h.client.toggleCamera();
    assert.equal(h.requests.at(-1).facingMode, 'environment');
    assert.equal(h.requests.at(-1).exact, false);
  } finally { h.client.reset(); }
});

test('single-camera devices hide the switch button', async () => {
  const h = clientHarness({ videoInputs: 1 });
  try {
    await connectVideoCall(h);
    assert.equal(h.states.at(-1).canSwitchCamera, false);
    const requestsBefore = h.requests.length;
    await h.client.switchCamera();
    assert.equal(h.requests.length, requestsBefore);
  } finally { h.client.reset(); }
});

test('requestMediaWithTimeout rejects a hung request and stops its late tracks', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const track = fakeTrack('video');
  let resolveRequest;
  const request = () => new Promise(resolve => { resolveRequest = resolve; });
  const promise = requestMediaWithTimeout(request, 1000);
  const assertion = assert.rejects(promise, error => { assert.equal(error.name, 'TimeoutError'); return true; });
  context.mock.timers.tick(1000);
  await assertion;
  resolveRequest(fakeStream([track]));
  await flush();
  assert.equal(track.stopped, true);
  const liveTrack = fakeTrack('video');
  await assert.doesNotReject(requestMediaWithTimeout(async () => fakeStream([liveTrack]), 1000));
  assert.equal(liveTrack.stopped, false);
});

test('call state stores the video flag and keeps it across accept', () => {
  const start = { type: 'start', callId, clientId: callerClient, mode: 'auto', video: true };
  const videoCall = nextCallState(null, start, 1, 2, 4, 100);
  assert.equal(videoCall.video, true);
  assert.equal(nextCallState(null, { ...start, video: undefined }, 1, 2, 4, 100).video, false);
  const accepted = nextCallState(videoCall, { type: 'accept', callId, clientId: calleeClient, mode: 'auto' }, 2, 1, 4, 200);
  assert.equal(accepted.video, true);
});

test('video calls carry the video flag from start to invite and negotiate', async () => {
  const SQL = await initSqlJs();
  const database = new SQL.Database();
  database.exec(readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  database.run("INSERT INTO users(id,username,display_name,password_hash,password_salt) VALUES(1,'alice','Alice','h','s'),(2,'bob','Bob','h','s')");
  database.run("INSERT INTO channels(id,name,kind,dm_key,created_by) VALUES(4,'dm','dm','1:2',1)");
  database.run('INSERT INTO channel_members(channel_id,user_id) VALUES(4,1),(4,2)');
  const values = new Map();
  const notifications = [];
  const leases = new Map();
  const storage = { get: async key => values.get(key), put: async (key, value) => values.set(key, structuredClone(value)), delete: async keys => { for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key); }, setAlarm: async () => {}, deleteAlarm: async () => {} };
  const env = { DB: createD1Adapter(database), USER_INBOX: { idFromName: name => name, get: user => ({ fetch: async (url, options) => {
    const payload = JSON.parse(options.body);
    if (new URL(url).pathname === '/notify') notifications.push({ user, payload });
    else if (new URL(url).pathname === '/call-release') { if (leases.get(user)?.callId === payload.callId) leases.delete(user); }
    else { if (leases.has(user) && leases.get(user).callId !== payload.callId) return Response.json({ ok: false }, { status: 409 }); leases.set(user, payload); }
    return Response.json({ ok: true });
  } }) } };
  const object = new VoiceCall({ storage }, env);
  const request = (userId, body) => object.fetch(new Request('https://internal/action?roomId=4', { method: 'POST', headers: createVerifiedPrincipalHeaders({ 'Content-Type': 'application/json' }, { userId }), body: JSON.stringify(body) }));
  try {
    const started = await request(1, { type: 'start', callId, clientId: callerClient, mode: 'auto', video: true });
    assert.equal(started.status, 200);
    assert.equal((await started.json()).call.video, true);
    const invite = notifications.find(event => event.payload.type === 'call_invite');
    assert.equal(invite.payload.video, true);
    assert.equal((await request(2, { type: 'accept', callId, clientId: calleeClient, mode: 'auto' })).status, 200);
    const negotiate = notifications.find(event => event.payload.type === 'call_negotiate');
    assert.equal(negotiate.payload.video, true);
  } finally { database.close(); }
});

test('chat header puts the video button before the voice button and wires the overlay', () => {
  const chatPage = readFileSync(new URL('../frontend/src/pages/ChatPage.vue', import.meta.url), 'utf8');
  const videoButton = chatPage.indexOf('voiceCall.startVideo(activeRoom)');
  const voiceButton = chatPage.indexOf('voiceCall.start(activeRoom)');
  assert.ok(videoButton > 0 && voiceButton > videoButton);
  assert.ok(chatPage.includes('<VideoCallOverlay v-if="callState.call?.video"'));
  assert.ok(chatPage.includes('<VoiceCallBar v-else'));
  const overlay = readFileSync(new URL('../frontend/src/components/chat/VideoCallOverlay.vue', import.meta.url), 'utf8');
  // Phone cameras shoot portrait: the self-view is a portrait tile on
  // narrow (mobile) screens and the usual landscape tile on desktop.
  assert.ok(overlay.includes('aspect-ratio: 9 / 16'));
  assert.ok(overlay.includes('aspect-ratio: 16 / 9'));
  // A portrait remote stream must never be cropped into a landscape tile:
  // both video elements use contain, so the picture is letterboxed whole.
  assert.ok(overlay.includes('.video-call-overlay__main { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain;'));
  assert.ok(overlay.includes('.video-call-overlay__self-video { width: 100%; height: 100%; object-fit: contain; }'));
  assert.ok(!overlay.includes('object-fit: cover'));
  assert.ok(overlay.includes('data-testid="video-call-switch-camera"'));
  assert.ok(overlay.includes('requestPictureInPicture'));
  assert.ok(overlay.includes('data-testid="video-call-hide-self"'));
  assert.ok(overlay.includes('data-testid="video-call-minimize"'));
});

test('video call message keys exist in every locale', () => {
  const keys = ['call.video', 'call.videoIncoming', 'call.permissionVideo', 'call.cameraTimeout',
    'call.cameraDenied', 'call.noRearCamera', 'call.noFrontCamera', 'call.cameraUnavailable',
    'call.cameraOff', 'call.cameraOn', 'call.switchCamera', 'call.swapVideo', 'call.hideSelf',
    'call.showSelf', 'call.minimizeVideo', 'call.expandVideo', 'call.pip', 'call.exitPip',
    'call.waitingVideo', 'call.remoteCameraOff'];
  for (const locale of ['zh-CN', 'en-US', 'zh-TW']) {
    const text = readFileSync(new URL(`../frontend/src/locales/${locale}.js`, import.meta.url), 'utf8');
    for (const key of keys) assert.ok(text.includes(`'${key}':`), `${locale} is missing ${key}`);
  }
});
