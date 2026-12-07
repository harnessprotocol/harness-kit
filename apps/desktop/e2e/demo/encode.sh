#!/usr/bin/env bash
# Turns the recorded webm into the README GIF and an MP4.
# Usage (from apps/desktop): pnpm demo:record && e2e/demo/encode.sh
set -euo pipefail
cd "$(dirname "$0")"
video=$(ls out/*/video.webm | head -1)
offset=$(cat out/start-offset.txt)
dest=../../../../docs/media
mkdir -p "$dest"

# record-demo.spec.ts lists the moments (seconds from the start of the video) when a
# loading screen or a note about an unfinished feature flashed by. Cut them out.
cut=$(python3 - "$offset" out/cuts.json <<'PY'
import json, sys
offset = float(sys.argv[1])
spans = sorted([max(a - offset, 0.0), b - offset] for a, b in json.load(open(sys.argv[2])))
merged = []
for a, b in spans:
    if merged and a <= merged[-1][1]:
        merged[-1][1] = max(merged[-1][1], b)
    else:
        merged.append([a, b])
terms = "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in merged) or "0"
print(f"select='not({terms})',setpts=N/FRAME_RATE/TB")
PY
)

ffmpeg -loglevel error -y -ss "$offset" -i "$video" -vf "$cut" \
  -c:v libx264 -pix_fmt yuv420p -crf 22 -movflags +faststart "$dest/demo.mp4"
ffmpeg -loglevel error -y -ss "$offset" -i "$video" \
  -vf "$cut,fps=10,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle" \
  "$dest/demo.gif"
ls -lh "$dest"/demo.*
