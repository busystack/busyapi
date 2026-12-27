# BusyAPI

BusyAPI is a workspace for authoring, inspecting, validating, and working with OpenAPI contracts. YAML and JSON files remain the canonical source. **Design**, **Source**, and **Reference** work from the same current document buffers; edits are published to disk only when saved.

BusyAPI provides native editing for **Swagger 2.0 and OpenAPI 3.0.x, 3.1.x and 3.2.x**. Documents retain their declared family and are not silently upgraded or converted. See [Tool support](docs/tool-support.md) and the [current verification matrix](docs/implementation/native-openapi-support.md) for workflow qualification and remaining work.

## Features

### Authoring and navigation

- **Design:** Native editors for operations, parameters, request and response bodies, security, servers, schemas, examples, components, callbacks, and webhooks. Large values open in focused editors; edits preserve unaffected source formatting and data.
- **Source:** YAML/JSON editing with syntax highlighting, completion, field help, folding, search, definition and usage navigation, diagnostics, and reviewed quick fixes. Available fixes are specific and limited; they do not invent missing contract content.
- **Reference:** Read-only, source-linked API and schema reference, including effective operation inheritance, definitions, uses, and physical source ownership. Reference does not send requests.
- **Migration:** [Review a specification conversion](docs/migration.md) and create a separate copy through the desktop or `busyapi migrate`. Unsupported mappings are reported before publication; see the verification matrix for current coverage.
- **Search:** Document and project text search with reviewed replacement, plus semantic search across configured roots. Searches include unsaved buffers and report incomplete indexes.

### Projects and document integrity

- In **Create Project**, choose **Project** to include `busyapi.yaml`, or **Contract only** to create a standard OpenAPI file. Choose the specification version and YAML or JSON format. Creation preserves existing API and project files; use a destination without an existing manifest for a contract-only file.
- Open an individual YAML/JSON contract with **Open File…**, or open a folder containing `busyapi.yaml` with **Open Folder…**. Existing contracts can be opened without creating a manifest; a standalone file has its own containing-directory dependency scope.
- Work with multiple named roots and shared resources. Local dependencies stay within approved contexts; additional directories and URI-to-file mappings require explicit configuration or session approval. Remote references are not automatically fetched.
- Stage new files, file moves and deletions, component extraction/inlining/renaming, definition moves, property changes, and operation/path relocation through impact reviews. Related source and reference changes form undoable transactions; filesystem changes are published on Save.
- Remove a root registration independently of deleting its file. Operations that cannot safely preserve references, schema identities, YAML ownership, or retrieval context are refused rather than silently rewritten.
- Preserve unaffected authored source, including comments, quoting, aliases, line endings, and numeric values. Unsaved drafts, external file conflicts, and interrupted publications have explicit recovery paths; recovered content does not overwrite newer disk files automatically.

### Validation and governance

- Validate OpenAPI structure, references and JSON Schema dialects, with source-linked findings in **Problems** and Source.
- Use the built-in policy checks or Spectral rulesets, including the bundled `spectral:oas` preset. Executable custom policy rules require explicit one-run review and an available restricted native execution environment; they are never run merely by opening a project.
- Review static security-design advice separately from contract validity. Validation, governance, example/schema compatibility, and runtime conformance are distinct results; incomplete checks are not reported as clean.
- Export check/lint diagnostics as **SARIF 2.1.0** and selected contract-test results as **JUnit XML** for CI.

### API execution, testing, and Git

- **Try:** Prepare and send requests for a selected operation, including parameters, headers, authentication (API key, Basic, bearer, OAuth 2), request bodies, custom CAs/mTLS, and response inspection. Requests are sent only when explicitly started. Saving a redacted response as an example is a separate reviewed source edit.
- **Contract tests:** Run explicitly selected declarative cases with environments and assertions. Reports distinguish preparation refusals, dispatched requests and untested operations; a subset is not presented as full API coverage.
- **Mock:** Start a local Prism-backed mock, or explicitly start a validation proxy against a configured upstream target. Ordinary mock requests are not forwarded upstream.
- **Git:** Inspect changes and history, stage/unstage, commit, manage branches, and explicitly fetch, pull, or push. Source buffers, disk working tree, and index remain distinct. BusyAPI does not automatically stash, reset, force-push, or execute repository hooks.
- **Semantic diff:** Compare an explicit Git revision or merge base using the bundled `oasdiff` tooling while retaining the source diff and coverage limitations.

### Import and output

- **Import Project…:** Acquire a reviewed copy from a file, directory, HTTP(S) contract, or Git repository. **Open** edits the original in place; **Import** creates a new destination. Imported contract bytes and relative resource identities are preserved where possible. Additional network resources require approval and unresolved dependencies remain visible; imported repositories do not run hooks or submodules.
- **Bundle API…:** Produce either a derived single-file OpenAPI JSON bundle or an **original resource package** with the original documents, URI mapping, provenance, and a Linux amd64 headless loader. Outputs do not replace canonical source files.
- **Build documentation…:** Generate offline `native-reference`, Swagger UI, or Redoc documentation. Native Reference is built into the workspace; supplementary Swagger/Redoc windows need a complete GTK3/WebKitGTK 4.1 runtime. Headless exports and native Reference do not need to open WebKit. Renderer-specific compatibility limitations are documented separately.
- **Generate Client…:** Use the packaged OpenAPI Generator 7.26.0 and private Java runtime to produce a reviewed client output. Generation never edits the API contract or executes generated code. Some OpenAPI 3.2 and complex 3.1 constructs are not supported by the upstream generator; incompatible runs fail without publishing partial output.

Generated outputs are published to new destinations by default. Replacing an existing BusyAPI-owned output requires an explicit review of its unchanged ownership receipt; hand-modified or unrelated directories are not silently overwritten.

## Project configuration

A project manifest, `busyapi.yaml`, identifies its OpenAPI roots and optional project settings. A minimal multi-resource example is:

```yaml
version: 1
roots:
  - name: public
    path: openapi.yaml
resourceMappings:
  "https://schemas.example/model": cached/model.yaml
```

`resourceMappings` associates a reference URI with an approved local file; it does not download the URI or grant access outside approved directories. Omit it when no mapping is needed. Projects can also configure environments, authentication references, TLS files, declarative tests, mocking, and policy rulesets. Secrets are stored using the scoped desktop Secret Service bridge or supplied explicitly for a headless test; plaintext secret values do not belong in the manifest.

The GUI works with current unsaved buffers. CLI commands operate on saved inputs. This distinction also applies to bundle, documentation, tests, and other operations that capture a source snapshot. The desktop stores persistent authentication values through its Secret Service bridge; headless tests can receive explicitly provided secret references over standard input without writing the values to configuration.

## Command-line interface

The Linux bundle includes `busyapi-desktop` and the independent compiled `busyapi` CLI. These examples show the main commands; use `busyapi --help` and each command's help for available options.

```sh
# Create a project and check its saved contracts.
busyapi init ./my-api --title 'My API' --api-version 1.0.0 --openapi 3.2.1 --format yaml
busyapi check ./my-api --json
busyapi lint ./my-api --ruleset spectral:oas --json

# Create a contract without a project manifest.
busyapi init ./standalone-api --title 'My API' --api-version 1.0.0 --openapi 3.0.4 --standalone
busyapi check ./standalone-api/openapi.yaml --json

# Work with project resources and publish derived outputs.
busyapi import ./incoming/openapi.yaml --kind file --output ./imported-api --json
busyapi bundle ./my-api --output ./derived-api --json
busyapi bundle ./my-api --format resource-package --output ./portable-resources --json
busyapi build-docs ./my-api --output './offline docs' --preset native-reference --json

# API tooling and version comparison.
busyapi diff ./my-api --base HEAD~1 --fail-on breaking --json
busyapi generate --list-generators --json
busyapi generate ./my-api --root openapi.yaml --generator typescript-fetch --output ./client --json
busyapi mock ./my-api --port 0 --json
busyapi test ./my-api --case smoke --environment local --json

# Reports for continuous integration.
busyapi check ./my-api --sarif check.sarif --json
busyapi test ./my-api --case smoke --environment local --junit tests.xml --json
```

Other supported options include `--root` for an explicitly selected root, `--map-resource` and `--allow-directory` for approved reference contexts, `--format resource-package` for multi-file output, and `--proxy` for explicitly enabled mock proxying. URL and Git imports are also available. The [GitHub Actions](examples/ci/github-actions.yml) and [GitLab CI](examples/ci/gitlab-ci.yml) examples demonstrate CI use.

For `check` and `lint`, exit codes have these meanings:

| Code | Meaning |
| --- | --- |
| `0` | Complete and clean |
| `1` | Contract findings or syntax failure |
| `2` | Incomplete or unsupported analysis |
| `3` | Operational or configuration failure |

For `diff`, code `1` means the chosen failure threshold was met; for `test`, it means a selected case failed. These commands retain codes `2` and `3` for incomplete execution and operational errors. Structured machine output goes to stdout and operational diagnostics to stderr.

## Build on Linux

### Requirements

- **Flutter 3.50.1 / Dart 3.14.0**, **Node 24.15.0** (complete matching distribution, including npm), and **Python 3.11+**.
- GTK 3, libhandy, libsecret, and GTK3-compatible **WebKitGTK 4.1**, plus `clang`, CMake 3.24 or newer, `ninja-build`, `make`, and `pkg-config`.
- On distributions using Debian-style development packages: `libgtk-3-dev`, `libhandy-1-dev`, `libwebkit2gtk-4.1-dev`, and `libsecret-1-dev`. The bundled Git build also uses `libcurl4-openssl-dev`, `libssl-dev`, `libexpat1-dev`, and `zlib1g-dev`.
- The official, unmodified Flutter SDK at the pinned revision. Linux builds use its mode-matched engine and bundled Dart SDK.

Set `BUSYAPI_FLUTTER` to the pinned Flutter SDK and `BUSYAPI_NODE` to the verified Node executable from its matching distribution. Dependency and tool preparation is explicit; BusyAPI does not install npm packages or download executable tools at application runtime.

### Prepare the toolchain

Use the official Flutter 3.50.1 SDK with Dart 3.14.0 from the
[Flutter SDK archive](https://docs.flutter.dev/install/archive). Before using an
existing SDK, check its origin and verify the selected inputs without executing it:

```sh
python3 tools/verify_flutter_sdk.py --sdk /path/to/flutter --mode release
```

This checks the pinned source revision, unchanged tracked source and selected
engine/runtime bytes against independent official file identities. No retained
SDK archives or network access are needed. The verifier does not download,
install, repair or replace an SDK. CMake performs SDK admission once per build;
installation and packaging verify the actual distributed engine bytes. Native
runtime acceptance remains a separate check.

Prepare locked dependencies explicitly:

```sh
flutter pub get --enforce-lockfile
(cd packages/busyapi_core && dart pub get --enforce-lockfile)
tools/build_engine.sh prepare
tools/build_documentation_assets.sh prepare
# Explicitly provision the browser used only by renderer qualification:
"$BUSYAPI_NODE" tools/documentation_renderers/node_modules/playwright/cli.js install chromium
```

A full-featured build also requires the pinned diff, client-generator, and native governance inputs to be provisioned once or supplied from already verified local assets:

```sh
python3 tools/prepare_m3_tools.py --output build/m3-tools --provision
python3 tools/prepare_generator.py --output build/generator --provision
python3 tools/provision_policy_inputs.py --provision --node-include /path/to/node24/include/node
```

Provisioning uses locked input identities. Contract compilation also needs the
pinned policy declarations, C++ compiler and libseccomp link library; it does not
obtain them from a test. The existing production builder performs TypeScript
checking, production bundling, dependency review, native-helper preparation,
notices and receipts without installing dependencies or running suites:

```sh
tools/build_engine.sh compile
tools/build_documentation_assets.sh
```

`prepare_contract_assets.py` remains the production builder used by this command,
CMake and test-runtime staging. Its `RUNTIME_ENTRYPOINTS` is the production
inventory. `tools/contract_engine/test-suites.json` registers test-only helpers,
all ordinary Engine suites, renderer checks and their original Node flags.
The separate kernel isolation harness remains a required CI gate. Registered renderer checks retain exact dependency, notice and output checks. Ordinary application builds reuse
prepared assets without downloading them. The governance isolation path requires **Landlock ABI 3** and **libseccomp 2.5.5+**; missing required isolation is not treated as a successful policy run. See [Architecture](docs/architecture.md) and [Third-party distribution](docs/third-party.md) for platform and dependency boundaries.

#### Git workspace and build verification

Open the canonical Git worktree root as a BusyAPI project to use the shared
Commit and Git Log workspace. Use **Semantic review** for OpenAPI-specific
changes between a historical contract and the active authoring state.

Use `BUSYAPI_FLUTTER=/home/albert/flutter/bin/flutter` for the local official
SDK and `tools/check_git_presentation.sh --shared-suite` to audit BusyAPI's
integration and run the shared engine, Flutter and native accessibility suites.
After provisioning build dependencies, set `BUSYAPI_BUILD_OFFLINE=1` for locked
offline restoration. The Linux bundle carries Git and its native helper
alongside the desktop and CLI executables.

## Build and launch

```sh
tools/build_linux.sh release
build/linux/x64/release/bundle/busyapi-desktop
```

The CLI resides in the same release bundle. Run executables from the completed `bundle` directory, not `intermediates_do_not_run`. Normal `flutter run -d linux`, IDE debugging, and Flutter debug/profile/release builds use the same SDK and install the matching assets through CMake.

For an editor development build with already installed locked dependencies, use
`BUSYAPI_BUILD_OFFLINE=1 tools/build_linux.sh editor`. To launch through Flutter,
use `BUSYAPI_BUILD_PROFILE=editor flutter run --no-pub -d linux`. This explicit
profile builds authoring/validation and conversion helpers without the JRE,
oasdiff, supplementary renderer or executable governance isolation inputs.
Unavailable tool actions report their missing assets; governance never runs
without isolation. It is not a release or acceptance build. The default
`tools/build_linux.sh` path assembles every approved capability and verifies
installed assets. Assembly does not run behavioral suites or qualify a release.

The Snap recipe requires `BUSYAPI_NODE_INCLUDE` and `BUSYAPI_SECCOMP_INCLUDE`
pointing to explicitly supplied official declaration headers. The existing policy
preparer checks their locked hashes and stages them before contract preparation;
installed system development packages do not substitute for those inputs.

### Development checks

```sh
tools/build_engine.sh prepare-tests
tools/build_engine.sh test-all
# Optional focused subset; never qualifies the full Engine gate:
tools/build_engine.sh test-focused tools/contract_engine/test_native_families.cjs
tools/prepare_test_runtime.sh
(cd packages/busyapi_core && dart test)
# Small core suites can prepare without Java, renderers, oasdiff or policy isolation:
tools/prepare_test_runtime.sh --core
flutter analyze
flutter test --no-pub
tools/build_engine.sh typecheck
python3 -m unittest tools.test_contract_assets tools.test_package_linux
python3 tools/artifact_smoke.py build/linux/x64/release/bundle
```

Run `compile` before `prepare-tests`; running tests refuses missing or stale
production/test artifacts. The Engine package's `build`, `prepare:tests`, `test`
and `test:focused` scripts delegate to these phases. Test-helper signatures track
compiled inputs; semantic suites run against those helpers without a persistent
full-suite acceptance receipt.

Python build and tool checks use the completed release bundle by default;
`BUSYAPI_TEST_BUNDLE` can select another complete candidate. Application-notice
checks follow the current compiler receipt and its actual build mode, so they
do not require an additional debug build.

To assemble and automatically qualify one candidate in the same invocation:

```sh
python3 tools/qualify_linux.py
```

Assembly, analysis and helper preparation must succeed before behavioral checks.
The official Flutter widget harness runs once, followed sequentially by Core/CLI
tests, registered Engine/renderer suites, renderer asset checks and installed
artifact smoke checks. Every independent check runs even if an earlier check
fails; any failure rejects the candidate. Flutter and Dart use their standard
test concurrency. Changed candidate inputs or installed files also reject
qualification. Process-test helpers are prepared
separately without rebuilding production assets. `BUSYAPI_TEST_BUNDLE` selects
the installed product; `BUSYAPI_TEST_FIXTURE_DIRECTORY` selects only development
process executables (default `build/test-runtime`). Qualification fixes these to
the release candidate and the separate helper directory, respectively; helpers
never enter the distributed bundle. CI retains additional tooling,
kernel, SDK and native-lifetime gates. No earlier successful test run qualifies a
later candidate.

Native interaction, WebKit integration, strict-Snap packaging, and paint/input performance need separate platform qualification. Headless tests and CLI smoke checks do not establish those results.

The native migration preflight checks the installed CLI's unpublished review and
preservation of original fixture bytes. Core admits engine protocol compatibility;
the engine owns conversion semantics. The preflight records their review without
reconstructing configuration transformations or certifying native input.

## Documentation

- [Architecture and security boundaries](docs/architecture.md)
- [Tool support and compatibility](docs/tool-support.md)
- [Third-party distribution inputs and notices](docs/third-party.md)
- [GitHub Actions example](examples/ci/github-actions.yml) · [GitLab CI example](examples/ci/gitlab-ci.yml)
