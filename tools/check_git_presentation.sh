#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
flutter_bin="${BUSYAPI_FLUTTER:-flutter}"
dart_bin="$(dirname "$(readlink -f "$(command -v "$flutter_bin")")")/cache/dart-sdk/bin/dart"
python3 tools/git_package_inputs.py
engine="$(python3 tools/package_root.py busystack_git)"
ui="$(python3 tools/package_root.py busystack_git_flutter)"
verification="$(mktemp -d)"
trap 'rm -rf -- "$verification"' EXIT
mkdir "$verification/ui"
cp -a "$ui"/. "$verification/ui"
pub_args=(--enforce-lockfile)
if [[ "${BUSYAPI_BUILD_OFFLINE:-0}" == 1 ]]; then pub_args+=(--offline); fi
(
  cd "$verification/ui"
  "$flutter_bin" pub get "${pub_args[@]}"
  "$dart_bin" run tool/test_native_presentation_audit.dart
  python3 tool/test_consumer_consistency.py
  "$dart_bin" run tool/check_native_presentation.dart lib/src \
    "$root/lib/src/workspace/git_workspace.dart"
  if [[ ${1:-} == --shared-suite ]]; then
    export BUSYSTACK_GIT_EXECUTABLE="$verification/runtime/git-runtime/bin/git"
    export BUSYSTACK_TEST_GIT="$BUSYSTACK_GIT_EXECUTABLE"
    export BUSYSTACK_TEST_GIT_256="$BUSYSTACK_GIT_EXECUTABLE"
    export BUSYSTACK_GIT_HELPER_PATH="$verification/runtime/busystack-git-helper"
    python3 "$engine/tool/build_runtime.py" --build-dir "$verification/runtime"
    (
      mkdir "$verification/engine"
      cp -a "$engine"/. "$verification/engine"
      cd "$verification/engine"
      "$dart_bin" pub get "${pub_args[@]}"
      "$dart_bin" run tool/check_git.dart
      "$dart_bin" test --concurrency=2
    )
    "$flutter_bin" test --no-pub
    cmake -S linux/native -B "$verification/native" -G Ninja
    cmake --build "$verification/native"
    dbus-run-session -- xvfb-run -a ctest --test-dir "$verification/native" --output-on-failure
  fi
)
