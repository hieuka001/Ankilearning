/**
 * Nhạc nền tập trung — các bản ambient tự tạo bằng ffmpeg (sine pad, xem
 * scripts/generate-ambient-tracks.sh), không dùng nhạc có bản quyền.
 *
 * Mỗi track là một file MP3 ~5 phút, vòng lặp liền mạch: mọi tần số sine và
 * chu kỳ tremolo đều chia hết cho độ dài track nên điểm cuối nối với điểm
 * đầu không có tiếng "cụp". Chỉ phát khi người dùng bật nhạc nền.
 */

export interface AmbientTrack {
  id: string;
  src: string;
  label: string;
  description: string;
}

export const AMBIENT_TRACKS: AmbientTrack[] = [
  {
    id: 'gentle',
    src: '/audio/ambient-gentle.mp3',
    label: 'Êm dịu',
    description: 'Hợp âm trưởng đệm chậm, thư giãn.',
  },
  {
    id: 'focus',
    src: '/audio/ambient-focus.mp3',
    label: 'Tập trung',
    description: 'Đệm trầm ổn định, ít biến đổi.',
  },
  {
    id: 'night',
    src: '/audio/ambient-night.mp3',
    label: 'Đêm khuya',
    description: 'Drone trầm, rất nhẹ.',
  },
  // Ba bản có giai điệu tự sáng tác cho app (scripts/generate-melodic-tracks.py):
  // tinh thần anime rock/pop phấn chấn, không sao chép bài hát nào.
  {
    id: 'bay-len',
    src: '/audio/melodic-bay-len.mp3',
    label: 'Bay lên',
    description: 'Giai điệu phấn chấn, nhịp trống dồn dập.',
  },
  {
    id: 'binh-minh',
    src: '/audio/melodic-binh-minh.mp3',
    label: 'Bình minh',
    description: 'Sáng và nhẹ, piano cùng giai điệu chính.',
  },
  {
    id: 'duong-ve',
    src: '/audio/melodic-duong-ve.mp3',
    label: 'Đường về',
    description: 'Ấm áp, nhịp vừa, dễ tập trung.',
  },
];

export const DEFAULT_AMBIENT_TRACK_ID = 'gentle';

export const isAmbientTrackId = (value: unknown): value is string =>
  typeof value === 'string' && AMBIENT_TRACKS.some((track) => track.id === value);

/** Track theo id; id lạ/thiếu thì về bản mặc định (không bao giờ crash). */
export const resolveAmbientTrack = (id?: string | null): AmbientTrack =>
  AMBIENT_TRACKS.find((track) => track.id === id) ?? AMBIENT_TRACKS[0];
