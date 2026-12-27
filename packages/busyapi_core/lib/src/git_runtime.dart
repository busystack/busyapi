import 'dart:io';

import 'package:path/path.dart' as p;

/// The desktop and CLI executables share the relocatable Git runtime.
class BusyApiGitRuntime {
  BusyApiGitRuntime({String? executable}) {
    final environment = Platform.environment;
    final root = p.dirname(Platform.resolvedExecutable);
    final bundled = p.join(root, 'libexec/git-runtime/bin/git');
    final bundledHelper = p.join(root, 'libexec/busyapi/busystack-git-helper');
    final installed =
        environment.containsKey('SNAP') ||
        File(bundled).existsSync() ||
        File(bundledHelper).existsSync();
    this.executable =
        executable ??
        (installed ? bundled : environment['BUSYSTACK_GIT_EXECUTABLE']) ??
        bundled;
    helper =
        (installed
            ? bundledHelper
            : environment['BUSYSTACK_GIT_HELPER_PATH']) ??
        bundledHelper;
  }

  late final String executable;
  late final String helper;
}
