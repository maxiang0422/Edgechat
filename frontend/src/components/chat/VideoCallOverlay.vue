<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ArrowLeftRight, ChevronUp, Eye, Mic, MicOff, Minimize2, Phone, PhoneOff, PictureInPicture2, SwitchCamera, Video, VideoOff, Volume2, X } from '@lucide/vue';
import { useI18n } from '../../i18n.js';
import type { CallSnapshot } from '../calls/client.ts';

const props = defineProps<{
  state: CallSnapshot;
  getLocalStream: () => MediaStream | null;
  getRemoteStream: () => MediaStream | null;
}>();
defineEmits(['accept', 'hangup', 'mute', 'toggleCamera', 'switchCamera', 'play']);
const { t } = useI18n();

const swapped = ref(false);
const selfHidden = ref(false);
const minimized = ref(false);
const pipActive = ref(false);
const mainVideo = ref<HTMLVideoElement | null>(null);
const selfVideo = ref<HTMLVideoElement | null>(null);

const cameraOn = computed(() => props.state.cameraOn);
const remoteVideo = computed(() => props.state.remoteVideo);
const mainIsLocal = computed(() => swapped.value && cameraOn.value);
const mainStream = computed(() => mainIsLocal.value ? props.getLocalStream() : props.getRemoteStream());
const stripStream = computed(() => {
  if (mainIsLocal.value) return remoteVideo.value ? props.getRemoteStream() : null;
  return cameraOn.value && !selfHidden.value ? props.getLocalStream() : null;
});
const canSwap = computed(() => cameraOn.value && remoteVideo.value);
const pipSupported = computed(() => typeof document !== 'undefined'
  && 'pictureInPictureEnabled' in document && document.pictureInPictureEnabled === true);
const statusText = computed(() => {
  const phase = props.state.phase;
  if (phase === 'incoming') return t('call.videoIncoming');
  if (phase === 'permission') return t('call.permissionVideo');
  return t(`call.${phase}`);
});
const mainPlaceholder = computed(() => {
  if (mainStream.value) return '';
  if (props.state.phase === 'connected') return t('call.remoteCameraOff');
  return t('call.waitingVideo');
});

function duration(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
const onEnterPip = () => { pipActive.value = true; };
const onLeavePip = () => { pipActive.value = false; };
let pipVideo: HTMLVideoElement | null = null;
function attach() {
  if (mainVideo.value) mainVideo.value.srcObject = mainStream.value ?? null;
  if (selfVideo.value) selfVideo.value.srcObject = stripStream.value ?? null;
  // The main video element is recreated when the call leaves the incoming
  // phase, so (re)attach the picture-in-picture listeners here.
  const video = mainVideo.value;
  if (video && pipVideo !== video) {
    if (pipVideo) {
      pipVideo.removeEventListener('enterpictureinpicture', onEnterPip);
      pipVideo.removeEventListener('leavepictureinpicture', onLeavePip);
    }
    video.addEventListener('enterpictureinpicture', onEnterPip);
    video.addEventListener('leavepictureinpicture', onLeavePip);
    pipVideo = video;
  }
}
watch([mainStream, stripStream, () => props.state.phase, minimized], attach, { flush: 'post' });
onMounted(attach);
onBeforeUnmount(() => {
  if (pipVideo) {
    pipVideo.removeEventListener('enterpictureinpicture', onEnterPip);
    pipVideo.removeEventListener('leavepictureinpicture', onLeavePip);
  }
});
async function togglePip() {
  const video = mainVideo.value;
  if (!video) return;
  try {
    if (document.pictureInPictureElement === video) { await document.exitPictureInPicture(); return; }
    await video.requestPictureInPicture();
  } catch {
    // 画中画现在不可用（比如还没有视频轨道），按钮保持可用。
  }
}
function handleSwap() {
  if (!canSwap.value) return;
  selfHidden.value = false;
  swapped.value = !swapped.value;
}
</script>

<template>
  <section v-if="state.call" class="video-call-overlay" :aria-label="t('call.video')">
    <div v-show="minimized" class="video-call-overlay__mini" data-testid="video-call-minimized-bar">
      <Video :size="16" aria-hidden="true" />
      <span>{{ t('call.video') }} · {{ state.call.name }}</span>
      <button type="button" :aria-label="t('call.expandVideo')" :title="t('call.expandVideo')" data-testid="video-call-expand" @click="minimized = false"><ChevronUp :size="16" /></button>
      <button type="button" class="video-call-overlay__mini-hangup" :aria-label="t('call.hangup')" :title="t('call.hangup')" data-testid="video-call-hangup" @click="$emit('hangup')"><PhoneOff :size="16" /></button>
    </div>
    <div v-show="!minimized" class="video-call-overlay__full" data-testid="video-call-overlay" role="dialog" :aria-label="t('call.video')">
      <header class="video-call-overlay__header">
        <div class="video-call-overlay__identity" role="status" aria-live="polite">
          <strong :title="state.call.name">{{ state.call.name }}</strong>
          <span>{{ statusText }}<template v-if="state.route"> · {{ state.route }} · {{ duration(state.duration) }}</template></span>
        </div>
        <button type="button" :aria-label="t('call.minimizeVideo')" :title="t('call.minimizeVideo')" data-testid="video-call-minimize" @click="minimized = true"><Minimize2 :size="18" /></button>
        <button type="button" :aria-label="t('call.hangup')" :title="t('call.hangup')" data-testid="video-call-close" @click="$emit('hangup')"><X :size="18" /></button>
      </header>

      <div v-if="state.phase === 'incoming'" class="video-call-overlay__incoming">
        <p class="video-call-overlay__incoming-name">{{ state.call.name }}</p>
        <p>{{ t('call.videoIncoming') }}</p>
        <div class="video-call-overlay__incoming-actions">
          <button type="button" class="video-call-overlay__accept" :aria-label="t('call.accept')" :title="t('call.accept')" @click="$emit('accept')"><Phone :size="20" /></button>
          <button type="button" class="video-call-overlay__reject" :aria-label="t('call.reject')" :title="t('call.reject')" @click="$emit('hangup')"><PhoneOff :size="20" /></button>
        </div>
      </div>

      <template v-else>
        <div class="video-call-overlay__stage">
          <video ref="mainVideo" autoplay playsinline muted class="video-call-overlay__main" data-testid="video-call-main-video" />
          <div v-if="!mainStream" class="video-call-overlay__placeholder">{{ mainPlaceholder }}</div>
          <div v-if="stripStream" class="video-call-overlay__self" data-testid="video-call-self-view">
            <video ref="selfVideo" autoplay playsinline muted class="video-call-overlay__self-video" />
            <button type="button" class="video-call-overlay__hide-self" :aria-label="t('call.hideSelf')" :title="t('call.hideSelf')" data-testid="video-call-hide-self" @click="selfHidden = true"><X :size="12" /></button>
          </div>
        </div>

        <div class="video-call-overlay__controls">
          <button v-if="['connecting', 'connected'].includes(state.phase)" type="button" class="video-call-overlay__pill" :aria-label="state.muted ? t('call.unmute') : t('call.mute')" :title="state.muted ? t('call.unmute') : t('call.mute')" :aria-pressed="state.muted" data-testid="video-call-mic-control" @click="$emit('mute')"><MicOff v-if="state.muted" :size="16" /><Mic v-else :size="16" /><span>{{ state.muted ? t('call.unmute') : t('call.mute') }}</span></button>
          <button v-if="['connecting', 'connected'].includes(state.phase)" type="button" class="video-call-overlay__pill" :aria-label="cameraOn ? t('call.cameraOff') : t('call.cameraOn')" :title="cameraOn ? t('call.cameraOff') : t('call.cameraOn')" :aria-pressed="cameraOn" :disabled="state.cameraSwitching" data-testid="video-call-toggle-camera" @click="$emit('toggleCamera')"><VideoOff v-if="cameraOn" :size="16" /><Video v-else :size="16" /><span>{{ cameraOn ? t('call.cameraOff') : t('call.cameraOn') }}</span></button>
          <button v-if="state.canSwitchCamera && cameraOn" type="button" class="video-call-overlay__pill" :aria-label="t('call.switchCamera')" :title="t('call.switchCamera')" :disabled="state.cameraSwitching" data-testid="video-call-switch-camera" @click="$emit('switchCamera')"><SwitchCamera :size="16" /><span>{{ t('call.switchCamera') }}</span></button>
          <button type="button" class="video-call-overlay__pill" :aria-label="t('call.swapVideo')" :title="t('call.swapVideo')" :disabled="!canSwap" data-testid="video-call-swap" @click="handleSwap"><ArrowLeftRight :size="16" /><span>{{ t('call.swapVideo') }}</span></button>
          <button v-if="selfHidden && cameraOn && !mainIsLocal" type="button" class="video-call-overlay__pill" :aria-label="t('call.showSelf')" :title="t('call.showSelf')" data-testid="video-call-show-self" @click="selfHidden = false"><Eye :size="16" /><span>{{ t('call.showSelf') }}</span></button>
          <button v-if="pipSupported" type="button" class="video-call-overlay__pill" :class="{ 'video-call-overlay__pill--active': pipActive }" :aria-label="pipActive ? t('call.exitPip') : t('call.pip')" :title="pipActive ? t('call.exitPip') : t('call.pip')" :disabled="!mainStream" data-testid="video-call-pip" @click="togglePip"><PictureInPicture2 :size="16" /><span>{{ pipActive ? t('call.exitPip') : t('call.pip') }}</span></button>
          <button v-if="state.needsPlay" type="button" class="video-call-overlay__pill" :aria-label="t('call.play')" :title="t('call.play')" @click="$emit('play')"><Volume2 :size="16" /><span>{{ t('call.play') }}</span></button>
          <button type="button" class="video-call-overlay__pill video-call-overlay__pill--danger" :aria-label="t('call.hangup')" :title="t('call.hangup')" data-testid="video-call-hangup" @click="$emit('hangup')"><PhoneOff :size="16" /><span>{{ t('call.hangup') }}</span></button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.video-call-overlay { position: fixed; inset: 0; z-index: 70; display: flex; flex-direction: column; background: #0f1115; color: #e5e7eb; }
.video-call-overlay__mini { position: fixed; right: 16px; bottom: 16px; z-index: 70; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid #374151; border-radius: 999px; background: rgba(17, 24, 39, 0.95); color: #e5e7eb; font-size: 12px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4); }
.video-call-overlay__mini span { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.video-call-overlay__mini button { border: 0; border-radius: 999px; padding: 4px; display: grid; place-items: center; background: transparent; color: inherit; cursor: pointer; }
.video-call-overlay__mini button:hover { background: #374151; }
.video-call-overlay__mini button.video-call-overlay__mini-hangup { background: #dc2626; color: #fff; }
.video-call-overlay__full { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.video-call-overlay__header { flex: none; display: flex; align-items: center; gap: 8px; padding: 12px 16px; }
.video-call-overlay__identity { flex: 1; min-width: 0; }
.video-call-overlay__identity strong, .video-call-overlay__identity span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 1.5; }
.video-call-overlay__header button { flex: 0 0 36px; width: 36px; height: 36px; border: 0; border-radius: 6px; display: grid; place-items: center; background: transparent; color: inherit; cursor: pointer; }
.video-call-overlay__header button:hover { background: #ffffff14; }
.video-call-overlay__incoming { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px; text-align: center; }
.video-call-overlay__incoming-name { font-size: 20px; font-weight: 600; }
.video-call-overlay__incoming-actions { display: flex; gap: 24px; margin-top: 16px; }
.video-call-overlay__incoming-actions button { width: 56px; height: 56px; border: 0; border-radius: 999px; display: grid; place-items: center; color: #fff; cursor: pointer; }
.video-call-overlay__accept { background: #257d4e; }
.video-call-overlay__reject { background: #bf3434; }
.video-call-overlay__stage { position: relative; flex: 1; min-height: 0; background: #000; }
.video-call-overlay__main { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
.video-call-overlay__placeholder { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px; text-align: center; font-size: 14px; color: #9ca3af; }
.video-call-overlay__self { position: absolute; top: 12px; left: 12px; width: 96px; aspect-ratio: 9 / 16; overflow: hidden; border-radius: 12px; background: #000; box-shadow: 0 0 0 1px #374151; }
.video-call-overlay__self-video { width: 100%; height: 100%; object-fit: contain; }
.video-call-overlay__hide-self { position: absolute; top: 4px; right: 4px; border: 0; border-radius: 999px; padding: 2px; display: grid; place-items: center; background: rgba(0, 0, 0, 0.6); color: #fff; cursor: pointer; }
.video-call-overlay__controls { flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; padding: 8px 12px 16px; }
.video-call-overlay__pill { display: inline-flex; align-items: center; gap: 6px; border: 1px solid #374151; border-radius: 999px; padding: 6px 12px; background: rgba(17, 24, 39, 0.9); color: #d1d5db; font-size: 12px; cursor: pointer; }
.video-call-overlay__pill:hover { background: #1f2937; }
.video-call-overlay__pill:disabled { cursor: not-allowed; opacity: 0.4; }
.video-call-overlay__pill--active { border-color: rgba(16, 185, 129, 0.6); color: #a7f3d0; }
.video-call-overlay__pill--danger { border-color: rgba(220, 38, 38, 0.6); background: rgba(127, 29, 29, 0.6); color: #fecaca; }
@media (min-width: 601px) {
  .video-call-overlay__self { width: 160px; aspect-ratio: 16 / 9; }
}
</style>
