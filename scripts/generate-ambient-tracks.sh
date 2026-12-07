#!/usr/bin/env bash
# Tạo 3 bản nhạc nền ambient cho AnkiLearning bằng ffmpeg — KHÔNG dùng nhạc
# có bản quyền. Mỗi track là pad sine ~5 phút, vòng lặp liền mạch.
#
# Vì sao liền mạch (đã kiểm chứng bằng đo mẫu, xem /tmp/seam_check2.py):
# - Mọi tần số sine có tối đa 2 chữ số thập phân → số chu kỳ trong 300 giây
#   là số nguyên, điểm cuối nối điểm đầu không lệch pha.
# - Tremolo 0.1 Hz = chu kỳ 10 giây → đúng 30 chu kỳ trong 300 giây
#   (ffmpeg không cho tremolo dưới 0.1 Hz).
# - KHÔNG dùng lowpass/alimiter: filter có trạng thái khởi đầu (IIR,
#   limiter lookahead) khiến trạng thái ở đầu file khác cuối file → tiếng
#   "cụp" ở điểm lặp. Chỉ dùng các khâu tĩnh/tuần hoàn (amix, tremolo,
#   volume cố định).
# - Preroll 10 giây rồi cắt bỏ: mọi filter khởi động xong mới lấy 300 giây
#   chính, nên cả đầu lẫn cuối đều ở trạng thái ổn định.
# - Gain tĩnh đo từ peak thật của bản mix (2 lượt render), đỉnh ≈ -6 dB,
#   không dùng limiter động.
# Chạy: bash scripts/generate-ambient-tracks.sh
set -euo pipefail

OUT_DIR="$(cd "$(dirname "$0")/.." && pwd)/public/audio"
mkdir -p "$OUT_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# $1 = output file, $2 = tremolo depth, $3.. = "freq:volume" layers
make_track() {
  local out="$1" depth="$2"
  shift 2
  local inputs=() filters=() mix_labels=()
  local i=0
  for layer in "$@"; do
    local freq="${layer%%:*}"
    local vol="${layer##*:}"
    inputs+=(-f lavfi -i "sine=frequency=${freq}:duration=310")
    filters+=("[${i}]volume=${vol}[v${i}]")
    mix_labels+=("[v${i}]")
    i=$((i + 1))
  done
  local chain_prefix="$(IFS=';'; echo "${filters[*]}");$(IFS=''; echo "${mix_labels[*]}")amix=inputs=${i}:normalize=0,tremolo=f=0.1:d=${depth}"

  # Lượt 1: render 300 giây chính (sau preroll 10s) ở gain 1.0, đo peak.
  ffmpeg -y -v error "${inputs[@]}" -filter_complex \
    "${chain_prefix},atrim=10:310,asetpts=PTS-STARTPTS[aout]" \
    -map "[aout]" -c:a pcm_f32le "$TMP_DIR/mix.wav"
  local peak
  peak=$(ffmpeg -v info -i "$TMP_DIR/mix.wav" -af volumedetect -f null - 2>&1 \
    | grep -o 'max_volume: -[0-9.]* dB' | grep -o '\-[0-9.]*')
  # Đỉnh mục tiêu 0.5 (-6 dB).
  local gain
  gain=$(python3 -c "print(0.5 / (10 ** ($peak / 20)))")

  # Lượt 2: render lại với gain tĩnh, mã hoá MP3 64k.
  ffmpeg -y -v error "${inputs[@]}" -filter_complex \
    "${chain_prefix},volume=${gain},atrim=10:310,asetpts=PTS-STARTPTS[aout]" \
    -map "[aout]" -c:a libmp3lame -b:a 64k -metadata title="AnkiLearning ambient (generated)" "$out"
  echo "wrote $out (peak ${peak} dB -> gain ${gain})"
}

# Êm dịu — hợp âm Đô trưởng, đệm chậm.
make_track "$OUT_DIR/ambient-gentle.mp3" 0.35 \
  130.81:0.50 164.81:0.34 196.00:0.30 261.63:0.16 329.63:0.10

# Tập trung — La thứ, đệm trầm ổn định, biến đổi ít.
make_track "$OUT_DIR/ambient-focus.mp3" 0.20 \
  110.00:0.50 164.81:0.32 220.00:0.26 261.63:0.15

# Đêm khuya — drone Rê thứ trầm, rất nhẹ.
make_track "$OUT_DIR/ambient-night.mp3" 0.45 \
  73.42:0.55 110.00:0.34 146.83:0.24 174.61:0.14

ls -la "$OUT_DIR"/ambient-*.mp3
