#!/usr/bin/env bash
set -euo pipefail
apk=${1:?usage: android.sh package.apk}
tools="${ANDROID_HOME:?}/build-tools/36.0.0"
info=$("$tools/aapt2" dump badging "$apk")
manifest=$("$tools/aapt2" dump xmltree "$apk" --file AndroidManifest.xml)
resources=$("$tools/aapt2" dump resources "$apk")
package=org.ezchatpulse.client
version=${CLIENT_VERSION:?}
IFS=. read -r major minor patch <<< "$version"
code=$((10#$major * 1000000 + 10#$minor * 1000 + 10#$patch))
if [[ ${CLIENT_RELEASE:-false} == true ]]; then
  ! grep -Fq 'application-debuggable' <<< "$info" || exit 1
  grep -Eq 'android:autoVerify\([^)]*\)=true' <<< "$manifest"
  grep -Fq "\"${CLIENT_ORIGIN#https://}\"" <<< "$manifest"
  grep -Eq 'android:path\([^)]*\)="/"' <<< "$manifest"
  grep -Fq '="/{0,1}"' <<< "$manifest"
else
  package+=.debug
  version+=-debug
  ! grep -Fq 'android:autoVerify' <<< "$manifest" || exit 1
  "$tools/apksigner" verify "$apk"
fi
grep -Fq "package: name='$package'" <<< "$info"
grep -Fq "versionCode='$code'" <<< "$info"
grep -Fq "versionName='$version'" <<< "$info"
grep -Fq "minSdkVersion:'24'" <<< "$info"
grep -Fq "targetSdkVersion:'36'" <<< "$info"
grep -Fq "launchable-activity: name='org.ezchatpulse.client.MainActivity'" <<< "$info"
grep -Fq "\"$CLIENT_ORIGIN/?client=android-v1\"" <<< "$manifest"
grep -Fq "\"site\":\"$CLIENT_ORIGIN\"" <<< "$resources"
grep -Eq 'android:allowBackup\([^)]*\)=false' <<< "$manifest"
grep -Eq 'android:usesCleartextTraffic\([^)]*\)=false' <<< "$manifest"
grep -Fq 'com.google.androidbrowserhelper.trusted.ManageDataLauncherActivity' <<< "$manifest"
grep -Fq 'com.google.androidbrowserhelper.trusted.NotificationPermissionRequestActivity' <<< "$manifest"
grep -Fq 'com.google.androidbrowserhelper.trusted.DelegationService' <<< "$manifest"
grep -Fq 'android.permission.POST_NOTIFICATIONS' <<< "$info"
if grep -Eq 'ShortcutTrampolineActivity|android.permission.(READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|CAMERA|RECORD_AUDIO)' <<< "$manifest"; then
  exit 1
fi
"$tools/zipalign" -c -P 16 4 "$apk"
unzip -tq "$apk" assets/LICENSE.txt assets/NOTICE.txt META-INF/androidx/annotation/annotation/LICENSE.txt
echo "Verified $package client archive"
