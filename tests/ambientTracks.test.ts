import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AMBIENT_TRACKS,
  DEFAULT_AMBIENT_TRACK_ID,
  isAmbientTrackId,
  resolveAmbientTrack,
} from '../src/lib/ambientTracks';

describe('ambientTracks', () => {
  it('has three distinct tracks with unique ids and audio sources', () => {
    assert.equal(AMBIENT_TRACKS.length, 3);
    const ids = AMBIENT_TRACKS.map((track) => track.id);
    assert.equal(new Set(ids).size, 3);
    for (const track of AMBIENT_TRACKS) {
      assert.ok(track.src.startsWith('/audio/'), track.src);
      assert.ok(track.src.endsWith('.mp3'), track.src);
      assert.ok(track.label.length > 0);
    }
  });

  it('resolves the default track for missing or unknown ids', () => {
    assert.equal(resolveAmbientTrack().id, DEFAULT_AMBIENT_TRACK_ID);
    assert.equal(resolveAmbientTrack(null).id, DEFAULT_AMBIENT_TRACK_ID);
    assert.equal(resolveAmbientTrack('khong-co').id, DEFAULT_AMBIENT_TRACK_ID);
    assert.equal(resolveAmbientTrack('focus').id, 'focus');
  });

  it('validates stored track ids', () => {
    assert.equal(isAmbientTrackId('gentle'), true);
    assert.equal(isAmbientTrackId('night'), true);
    assert.equal(isAmbientTrackId('background-music'), false);
    assert.equal(isAmbientTrackId(undefined), false);
    assert.equal(isAmbientTrackId(42), false);
  });
});
