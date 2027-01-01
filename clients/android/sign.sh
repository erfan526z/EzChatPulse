#!/usr/bin/env bash
# Sign on a clean machine, after the Gradle build. No key material in the build tree.
set -euo pipefail
umask 077
input=${1:?usage: sign.sh unsigned.apk output-directory}
out=${2:?usage: sign.sh unsigned.apk output-directory}
tools="${ANDROID_HOME:?}/build-tools/36.0.0"
version=${CLIENT_VERSION:?}
origin=${CLIENT_ORIGIN:?}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
IFS=. read -r major minor patch <<< "$version"
code=$((10#$major * 1000000 + 10#$minor * 1000 + 10#$patch))
[[ -f $input && -f ${ANDROID_KEYSTORE:?} ]]
[[ -n ${ANDROID_STORE_PASSWORD:?} && -n ${ANDROID_KEY_ALIAS:?} && -n ${ANDROID_CERT_SHA256:?} ]]
# Refuse a debug build, a different app or a stale artifact before using the key.
info=$("$tools/aapt2" dump badging "$input")
manifest=$("$tools/aapt2" dump xmltree "$input" --file AndroidManifest.xml)
grep -Fq "package: name='org.ezchatpulse.client'" <<< "$info"
grep -Fq "versionCode='$code'" <<< "$info"
grep -Fq "versionName='$version'" <<< "$info"
grep -Eq 'android:autoVerify\([^)]*\)=true' <<< "$manifest"
grep -Fq "\"$origin/?client=android-v1\"" <<< "$manifest"
grep -Fq "\"${origin#https://}\"" <<< "$manifest"
! grep -Fq 'application-debuggable' <<< "$info" || exit 1
export ANDROID_KEY_PASSWORD="${ANDROID_KEY_PASSWORD:-$ANDROID_STORE_PASSWORD}"
mkdir -p "$out"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT

"$tools/zipalign" -P 16 -f 4 "$input" "$temp/aligned.apk"
"$tools/apksigner" sign --ks "$ANDROID_KEYSTORE" --ks-key-alias "$ANDROID_KEY_ALIAS" \
  --ks-pass env:ANDROID_STORE_PASSWORD --key-pass env:ANDROID_KEY_PASSWORD \
  --v4-signing-enabled false --out "$temp/app.apk" "$temp/aligned.apk"
"$tools/zipalign" -c -P 16 4 "$temp/app.apk"
"$tools/apksigner" verify --verbose --print-certs "$temp/app.apk" > "$temp/verification"
hash=$(awk '/^Signer #1 certificate SHA-256 digest:/ {print toupper($NF)}' "$temp/verification")
[[ $hash =~ ^[0-9A-F]{64}$ ]]
fingerprint=$(sed -E 's/(..)/\1:/g;s/:$//' <<< "$hash")
if [[ $fingerprint != "${ANDROID_CERT_SHA256^^}" ]]; then
  echo 'Signing certificate differs from ANDROID_CERT_SHA256. No release produced.' >&2
  exit 1
fi
jq -n --arg cert "$fingerprint" '[{
  relation: ["delegate_permission/common.handle_all_urls"],
  target: {namespace: "android_app", package_name: "org.ezchatpulse.client", sha256_cert_fingerprints: [$cert]}
}]' > "$out/assetlinks.json"
mv "$temp/app.apk" "$out/EzChatPulse-$version-android.apk"
