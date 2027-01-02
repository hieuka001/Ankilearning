import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_RECORDER_ERROR_MESSAGES,
  VoiceRecorderError,
  classifyRecorderError,
  formatDuration,
  initialRecorderState,
  isRecordingSupported,
  levelFromAnalyserData,
  pickMimeType,
  recorderReducer,
  type RecorderState,
} from '../src/lib/voiceRecorder';

test('pickMimeType: iOS Safari (chỉ mp4) -> audio/mp4', () => {
  assert.equal(pickMimeType((mime) => mime === 'audio/mp4'), 'audio/mp4');
});

test('pickMimeType: mp4 được ưu tiên hơn webm khi cả hai đều hỗ trợ', () => {
  assert.equal(pickMimeType(() => true), 'audio/mp4');
});

test('pickMimeType: Chrome (webm/opus) -> webm opus, rồi webm thường', () => {
  assert.equal(
    pickMimeType((mime) => mime.startsWith('audio/webm')),
    'audio/webm;codecs=opus',
  );
  assert.equal(pickMimeType((mime) => mime === 'audio/webm'), 'audio/webm');
});

test('pickMimeType: không hỗ trợ gì / isTypeSupported ném lỗi -> "" (mặc định trình duyệt)', () => {
  assert.equal(pickMimeType(() => false), '');
  assert.equal(
    pickMimeType(() => {
      throw new Error('bad mime');
    }),
    '',
  );
});

const recorded: RecorderState = { status: 'recorded', hasRecording: true, errorKind: null };

test('recorderReducer: luồng chính idle -> requesting -> recording -> recorded', () => {
  const requesting = recorderReducer(initialRecorderState, { type: 'REQUEST' });
  assert.equal(requesting.status, 'requesting');
  const recording = recorderReducer(requesting, { type: 'STARTED' });
  assert.equal(recording.status, 'recording');
  const done = recorderReducer(recording, { type: 'STOP' });
  assert.deepEqual(done, recorded);
});

test('recorderReducer: phát giọng mình / bản gốc rồi quay về recorded', () => {
  const own = recorderReducer(recorded, { type: 'PLAY_OWN' });
  assert.equal(own.status, 'playing-own');
  assert.equal(recorderReducer(own, { type: 'PAUSE' }).status, 'recorded');
  assert.equal(recorderReducer(own, { type: 'PLAYBACK_ENDED' }).status, 'recorded');

  // Đang phát giọng mình, bấm bản gốc -> chuyển thẳng sang bản gốc (A/B).
  const original = recorderReducer(own, { type: 'PLAY_ORIGINAL' });
  assert.equal(original.status, 'playing-original');
  assert.equal(recorderReducer(original, { type: 'PLAY_OWN' }).status, 'playing-own');
  assert.equal(recorderReducer(original, { type: 'PLAYBACK_ENDED' }).status, 'recorded');
});

test('recorderReducer: nghe bản gốc trước khi ghi -> xong quay về idle', () => {
  const original = recorderReducer(initialRecorderState, { type: 'PLAY_ORIGINAL' });
  assert.equal(original.status, 'playing-original');
  assert.equal(recorderReducer(original, { type: 'PLAYBACK_ENDED' }).status, 'idle');
  assert.equal(recorderReducer(original, { type: 'PAUSE' }).status, 'idle');
});

test('recorderReducer: ghi lại, xoá, lỗi và đóng lỗi', () => {
  assert.equal(recorderReducer(recorded, { type: 'REQUEST' }).status, 'requesting');
  assert.deepEqual(recorderReducer(recorded, { type: 'DELETE' }), initialRecorderState);

  const denied = recorderReducer(
    recorderReducer(initialRecorderState, { type: 'REQUEST' }),
    { type: 'ERROR', kind: 'denied' },
  );
  assert.deepEqual(denied, { status: 'error', hasRecording: false, errorKind: 'denied' });
  // Thử lại từ lỗi, hoặc đóng lỗi về idle.
  assert.equal(recorderReducer(denied, { type: 'REQUEST' }).status, 'requesting');
  assert.equal(recorderReducer(denied, { type: 'DISMISS_ERROR' }).status, 'idle');

  // Lỗi khi ghi lại: bản ghi cũ vẫn còn, đóng lỗi quay về recorded.
  const errorWithRecording = recorderReducer(recorded, { type: 'ERROR', kind: 'unknown' });
  assert.equal(errorWithRecording.hasRecording, true);
  assert.equal(recorderReducer(errorWithRecording, { type: 'DISMISS_ERROR' }).status, 'recorded');
});

test('recorderReducer: chuyển trạng thái không hợp lệ giữ nguyên trạng thái cũ', () => {
  // Dừng/phát khi chưa ghi gì.
  assert.equal(recorderReducer(initialRecorderState, { type: 'STOP' }), initialRecorderState);
  assert.equal(recorderReducer(initialRecorderState, { type: 'PLAY_OWN' }), initialRecorderState);
  assert.equal(recorderReducer(initialRecorderState, { type: 'STARTED' }), initialRecorderState);
  assert.equal(recorderReducer(initialRecorderState, { type: 'PAUSE' }), initialRecorderState);
  // Đang ghi thì không phát/ghi chồng được.
  const recording: RecorderState = { status: 'recording', hasRecording: false, errorKind: null };
  assert.equal(recorderReducer(recording, { type: 'REQUEST' }), recording);
  assert.equal(recorderReducer(recording, { type: 'PLAY_OWN' }), recording);
  assert.equal(recorderReducer(recording, { type: 'PLAY_ORIGINAL' }), recording);
  assert.equal(recorderReducer(recording, { type: 'DELETE' }), recording);
});

test('formatDuration: m:ss, kẹp âm/NaN', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(5), '0:05');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(65.9), '1:05');
  assert.equal(formatDuration(600), '10:00');
  assert.equal(formatDuration(3600), '60:00');
  assert.equal(formatDuration(-3), '0:00');
  assert.equal(formatDuration(Number.NaN), '0:00');
});

test('levelFromAnalyserData: im lặng 0, cực đại ~1, luôn trong 0..1', () => {
  assert.equal(levelFromAnalyserData(new Uint8Array(0)), 0);
  assert.equal(levelFromAnalyserData(new Uint8Array([128, 128, 128, 128])), 0);
  const loud = levelFromAnalyserData(new Uint8Array([0, 255, 0, 255]));
  assert.ok(loud > 0.99 && loud <= 1, `loud=${loud}`);
  // Lệch đều 64/128 = 0.5.
  assert.equal(levelFromAnalyserData(new Uint8Array([192, 192, 192])), 0.5);
  const mid = levelFromAnalyserData(new Uint8Array([128, 192, 64, 128]));
  assert.ok(mid > 0 && mid < 1, `mid=${mid}`);
});

test('isRecordingSupported: cần cả MediaRecorder và getUserMedia', () => {
  const full = {
    navigator: { mediaDevices: { getUserMedia: () => Promise.resolve() } },
    MediaRecorder: class {},
  };
  assert.equal(isRecordingSupported(full), true);
  assert.equal(isRecordingSupported({ navigator: full.navigator }), false);
  assert.equal(isRecordingSupported({ MediaRecorder: class {} }), false);
  assert.equal(isRecordingSupported({ navigator: { mediaDevices: {} }, MediaRecorder: class {} }), false);
  assert.equal(isRecordingSupported({}), false);
  // Node không có hai thứ này.
  assert.equal(isRecordingSupported(), false);
});

test('thông điệp lỗi tiếng Việt có đủ 3 nhóm và VoiceRecorderError mang kind', () => {
  for (const kind of ['denied', 'unsupported', 'unknown'] as const) {
    assert.ok(VOICE_RECORDER_ERROR_MESSAGES[kind].length > 10, kind);
    const error = new VoiceRecorderError(kind);
    assert.equal(error.kind, kind);
    assert.equal(error.message, VOICE_RECORDER_ERROR_MESSAGES[kind]);
  }
  assert.match(VOICE_RECORDER_ERROR_MESSAGES.denied, /micro/i);
});

test('classifyRecorderError: tên lỗi trình duyệt -> nhóm hướng dẫn', () => {
  assert.equal(classifyRecorderError({ name: 'NotAllowedError' }), 'denied');
  assert.equal(classifyRecorderError({ name: 'SecurityError' }), 'denied');
  assert.equal(classifyRecorderError({ name: 'NotFoundError' }), 'unsupported');
  assert.equal(classifyRecorderError({ name: 'NotSupportedError' }), 'unsupported');
  assert.equal(classifyRecorderError(new Error('boom')), 'unknown');
  assert.equal(classifyRecorderError(null), 'unknown');
  assert.equal(classifyRecorderError(new VoiceRecorderError('denied')), 'denied');
});
