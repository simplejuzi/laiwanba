#!/usr/bin/env bash
# 打 APK：把网页资源同步进 assets，编译、dex、签名。
# 依赖：ANDROID_JAR（android.jar，API 33）、D8_JAR（build-tools 里的 lib/d8.jar）
set -euo pipefail

cd "$(dirname "$0")" || exit 1

HERE="$(pwd)"
PROJ_ROOT="$(cd .. && pwd)"
BUILD="$HERE/.build"

ANDROID_JAR="${ANDROID_JAR:-/tmp/apkbuild/sdk-tmp/android-13/android.jar}"
D8_JAR="${D8_JAR:-/tmp/apkbuild/bt-tmp/android-14/lib/d8.jar}"
AAPT2="${AAPT2:-/usr/lib/android-sdk/build-tools/29.0.3/aapt2}"
ZIPALIGN="${ZIPALIGN:-/usr/lib/android-sdk/build-tools/29.0.3/zipalign}"
APKSIGNER="${APKSIGNER:-/usr/lib/android-sdk/build-tools/29.0.3/apksigner}"
OUT="${OUT_APK:-/sdcard/Download/DSH-Go/来玩吧.apk}"

for f in "$ANDROID_JAR" "$D8_JAR"; do
  [ -f "$f" ] || { echo "缺少依赖：$f（用环境变量指定）"; exit 1; }
done
for t in "$AAPT2" "$ZIPALIGN" "$APKSIGNER"; do
  [ -x "$t" ] || { echo "缺少工具：$t"; exit 1; }
done

echo "1/6 同步网页资源"
rm -rf app/assets/public app/assets/data
mkdir -p app/assets/public app/assets/data
cp "$PROJ_ROOT/public/index.html" app/assets/public/
cp "$PROJ_ROOT/public/app.js" app/assets/public/
cp "$PROJ_ROOT/public/styles.css" app/assets/public/
cp "$PROJ_ROOT"/data/*.txt app/assets/data/

echo "2/6 编译资源"
rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex"
"$AAPT2" compile --dir app/res -o "$BUILD/res.zip"
"$AAPT2" link -o "$BUILD/base.apk" -I "$ANDROID_JAR" \
  --manifest app/AndroidManifest.xml -R "$BUILD/res.zip" \
  -A app/assets --java "$BUILD/gen" --auto-add-overlay

echo "3/6 检查清单里的类是否都存在"
python3 - "$HERE" <<'PYCHECK'
import os, re, sys
here = sys.argv[1]
man = open(os.path.join(here, "app/AndroidManifest.xml"), encoding="utf-8").read()
pkg = re.search(r'package="([^"]+)"', man).group(1)
missing = []
for name in re.findall(r'android:name="\.([A-Za-z0-9_.]+)"', man):
    rel = name.replace(".", "/")
    if not os.path.exists(os.path.join(here, "app/src", pkg.replace(".", "/"), rel + ".java")):
        missing.append(name)
if missing:
    print("清单引用了不存在的类：" + ", ".join(missing))
    sys.exit(1)
print("    清单里的类都在")
PYCHECK

echo "3/6 编译 Java"
javac -source 8 -target 8 -nowarn \
  -bootclasspath "$ANDROID_JAR" \
  -classpath "$HERE/zxing-core.jar" \
  -d "$BUILD/classes" \
  $(find app/src "$BUILD/gen" -name '*.java')

echo "4/6 生成 dex"
(cd "$BUILD/classes" && jar cf "$BUILD/classes.jar" .)
java -Xmx1g -cp "$D8_JAR" com.android.tools.r8.D8 \
  --lib "$ANDROID_JAR" --min-api 24 \
  --output "$BUILD/dex" "$BUILD/classes.jar" "$HERE/zxing-core.jar"

echo "5/6 打包"
cp "$BUILD/base.apk" "$BUILD/unsigned.apk"
(cd "$BUILD/dex" && zip -q -X "$BUILD/unsigned.apk" classes.dex)

if [ ! -f "$HERE/debug.keystore" ]; then
  echo "    生成签名密钥"
  keytool -genkeypair -keystore "$HERE/debug.keystore" \
    -storepass android -keypass android -alias androiddebugkey \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi

"$ZIPALIGN" -f 4 "$BUILD/unsigned.apk" "$BUILD/aligned.apk"
"$APKSIGNER" sign --ks "$HERE/debug.keystore" --ks-pass pass:android \
  --key-pass pass:android --ks-key-alias androiddebugkey \
  --out "$OUT" "$BUILD/aligned.apk"

echo "6/6 完成"
ls -la "$OUT"
$APKSIGNER verify --print-certs "$OUT" | head -4
