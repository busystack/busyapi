# BusyAPI integration policy

Use the original Flutter 3.50.1 and Dart 3.14.0 SDK and the committed Pub
lockfiles. Restore with `--enforce-lockfile`. Use `--offline` after provisioning
the verified inputs for offline builds. Keep both shared Git release identities
aligned with BusyMark's release branch. Build and audit the Pub-resolved
packages discovered through `tools/package_root.py`.

The shared engine owns Git execution, typed repository operations and their
reviewed preconditions. The desktop mounts the shared Git workspace and review
surfaces using the common Yaru presentation. BusyAPI owns its project boundary,
trust confirmation, authoring buffers, localized host services and durable
draft location. Keep Git Commit, Log, Branches, diff and conflict presentation
inside `busystack_git_flutter`. Semantic OpenAPI comparisons remain BusyAPI
authoring features.

Keep historical resources bound to an immutable commit and the approved
project graph. Preserve the existing graph, resource and byte limits. See
`docs/architecture.md` for release API gaps that still require compatibility
code. A release or API gap must follow the shared packages' release process
before BusyAPI can consume a fix.

Run shared engine and UI suites, native presentation and accessibility audits,
the BusyAPI suites, installed release acceptance and strict Snap acceptance.
Keep the SDK, native runtime and original notice verification enabled. Commit
authorized first-party changes locally. Publishing and pushing require
authorization.
