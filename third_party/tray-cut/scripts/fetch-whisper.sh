#!/bin/sh
# whisper.cpp 프리빌드(리눅스 x64) + 모델을 받아 vendor/·models/ 에 배치한다.
#   sh scripts/fetch-whisper.sh [base|small]
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
MODEL=${1:-base}
TAG=b5907
VER=whisper.cpp-$TAG-linux-x64

case "$(uname -s)" in
  Linux) ;;
  *) echo "이 스크립트는 리눅스 x64 용입니다. Windows/macOS 는 docs/transcribe.md 를 보세요." >&2; exit 1 ;;
esac

mkdir -p "$ROOT/vendor" "$ROOT/models"
if [ ! -x "$ROOT/vendor/$VER/whisper-cli" ]; then
  echo "· whisper.cpp $TAG 바이너리 받는 중…"
  curl -fL --retry 3 -o "$ROOT/vendor/whisper.tar.gz" \
    "https://github.com/ggerganov/whisper.cpp/releases/download/$TAG/whisper-bin-ubuntu-x64.tar.gz"
  mkdir -p "$ROOT/vendor/$VER"
  tar xzf "$ROOT/vendor/whisper.tar.gz" -C "$ROOT/vendor/$VER" --strip-components=1
  rm -f "$ROOT/vendor/whisper.tar.gz"
fi

cat > "$ROOT/vendor/whisper-cli" <<'WRAP'
#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$DIR/whisper.cpp-b5907-linux-x64/whisper-cli" "$@"
WRAP
chmod +x "$ROOT/vendor/whisper-cli"

# libgomp 가 없는 배포판이면 같은 폴더에 넣는다
if ! ldconfig -p 2>/dev/null | grep -q 'libgomp.so.1' && [ ! -f "$ROOT/vendor/$VER/libgomp.so.1" ]; then
  echo "· libgomp 가 없습니다. 패키지 관리자로 libgomp1 을 설치하거나 바이너리 옆에 넣으세요." >&2
fi

if [ ! -f "$ROOT/models/ggml-$MODEL.bin" ]; then
  echo "· 모델 ggml-$MODEL.bin 받는 중…"
  curl -fL --retry 3 -o "$ROOT/models/ggml-$MODEL.bin.part" \
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL.bin"
  mv "$ROOT/models/ggml-$MODEL.bin.part" "$ROOT/models/ggml-$MODEL.bin"
fi

echo "완료. 확인:  node bin/tray-cut.js doctor"
