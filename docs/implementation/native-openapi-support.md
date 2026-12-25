# Native OpenAPI support

**Architectural recovery is incomplete. Native editing and release acceptance
remain unqualified.**

BusyAPI retains Flutter, the Dart core and the TypeScript engine; native Swagger
2.0 and OpenAPI 3.0/3.1/3.2; authoritative YAML/JSON; Source/Design/Reference;
explicit conversion, source fidelity, recovery, refactoring, runtime workflows,
outputs, CLI and Linux integration. Opening or editing preserves the declaration.

Use the [architecture contract](../architecture.md) and
[supported commands](../../README.md). Detailed dated results, failed runs and
former directives are in the [historical record](native-openapi-support-history.md).
Their instructions do not govern current work. Scoped source identities, measured
work and qualification receipts are in the
[measurement record](architecture-recovery-measurements.json).

## Current responsibility boundaries

| Responsibility | Owner and removed duplication |
| - | - |
| Editing | BufferStore exclusively owns text, BOM, presence/path, reload, recovery and replay. Reversible spans and logical history states replace history hashing; asynchronous revisions never move backward. |
| Drafts and feedback | The existing property input owner retains draft input. One accepted command awaits its promised recovery checkpoint; analysis consumes that revision separately. Recovery schedules affected owners. |
| Source views | Live views use typed source locations. Storage codecs interpret serialized keys at persistence/restoration. The existing windowed editor updates line geometry incrementally. |
| Captures | Reference acquisition returns dependencies before final presentation. Explicit ordinary/planner intent and actual immutable text separate shared syntax from contextual semantics. Folding constructs no graph. |
| Requests and execution | One complete preparation batch and decoder replace six RPC fallbacks and dispatch entries. Parameter and multipart planning retain their independent UI callers. Node owns scheduling; Dart owns transport and lifetime. |
| Runtime boundaries | Admission checks the actual four loaded workers. Internal helpers do not renegotiate nested representation maps. Credentials, TLS, selected-file freshness and final dispatch authority remain consequential boundaries. |
| Publication | PublicationStore is the sole source saver. Immutable prepared outputs share the existing publisher. Atomic writes, permissions, conflicts, interrupted publication and honest partial outcomes remain. |
| Streaming | One bounded worker owns framing and semantic state. Full-source/unfinished-record continuations, growing-buffer copying and the uncompressed response copy are removed. Noncooperative cancellation retires the affected worker. |
| Build | Existing editor/release profiles assemble candidates separately from qualification. Preparation is incremental, policy byproducts are declared, the duplicate widget harness and persistent full-suite receipt dependency are removed. |

Analysis no longer recursively expands operations into an unused `referenceValue`
tree or serializes full root extension values for location-only navigation. The
duplicate root-field name list is removed. Source indexes, exact example text,
native inspection and explicit captured data reads retain their consumers. Their
current runtime and transport checks are recorded below.

## Current conversion architecture

Every target uses the conversion-local compiler of immutable original input and
intended final occurrences. Rules select actual output programs; final reference,
Markdown and example spellings are chosen before one source-preserving emission.
Original and final contexts are reused for validation. Independent cold reopening
checks delivered identities and references.

The staged text-rewrite loop, intermediate-coordinate repair, provenance
composition, temporary-owner modules and alternate family writers are deleted.
SourcePlan serves refactoring only. Unread layout exports, copied resource maps,
placement-path strings and unused emitter modes are removed. The unused placement-reservation API and old
context-refusal branch are removed. Source locations use the direct original-to-final
relation; the redundant exported origins array is gone. Language implication,
evaluated annotations, dynamic references, exact values and resource identities
retain their actual semantic proofs.

Fifteen Schema adapters no longer construct unused preservation lists. Five
unread replacement wrappers, three unread unapplied lists, an unused tuple result
and duplicate dependency assignments are also removed. Their actual selection
plans and the certificates consumed by final validation remain.

All captured complete descriptions remain independently published entries.
Another API's use cannot give a secondary entry with empty Paths a native inactive
Path Item category in Swagger. The converter reports that precise target
restriction before output. Unversioned fragments retain their data and receive
roles through actual consumers. The reviewed cases now distinguish 18 precise
versioned restrictions from 16 explicit fragment positives; mixed 3.1/3.2 source
cases are not made positive by removing their required version declaration.

The selected sequential Media Schema is shared with its native consumers. Whole
array constraints and per-record item constraints remain together, including
item-only media and response examples. Complete independent Schema programs keep
their own interpretation. Ordinary captures also retain an entered Operation's
actual inherited Parameters and Servers without entering sibling operations.

One admitted external-example index now follows internal conversion and multipart
calls. Seven redundant constructor sites are removed. Mock startup also retains one
admitted context instead of three admissions in its parent process. Raw requests, including
contextual graph-cache hits, still validate their supplied packets. Original and
delivered byte sets remain distinct. Candidate evaluations consume their bound
source interpretation; genuinely synthesized proof roots remain separate.

Configured mapping keys are unordered. TypeScript admits physical retrieval and
actual document/Schema declarations together, then returns a canonical order
before Core hashes the final capture. Ordinary ordered Engine aliases retain
their first-alias contract. Live and historical Git acquisition share one packet
decoder; Git builds presentation once after dependency discovery. Ambiguous
undeclared aliases still reject during acquisition. The 256-URI and 64 KiB
configuration limits remain; actual aliases consume that existing budget.

Specialized forms use the existing authoring lease and property input owner.
An unchanged lease opens without another request. After an accepted inline edit,
a local structural capture supplies fields and exact example text without
awaiting schema evaluation or replacing current feedback. Retired acquisitions
stop before opening a form; failures for the current owner still propagate.
Form Apply retains its required source checkpoint after releasing the draft owner.

## Current automated qualification — 2026-12-25

The committed runtime source is bound by identity
`299867b9567b885948ee7100e0ad41287890fe4b59630434b344ad9bacfe7043`.
The latest frozen source is `276c735b`; the actual complete gate runs are:

| Gate | Executed result | Frozen source |
| - | - | - |
| Registered Engine | 216 suites; 21,022 standard cases and 80 custom checks passed; no failed, cancelled or skipped standard cases | `27638f24` |
| Core/CLI | All 264 files and 4,098 cases passed | `eeebdd3f` |
| Flutter | All 143 files and 1,338 cases passed | `276c735b` |
| Static analysis | Zero issues | `276c735b` |
| Renderer assets | Six checks passed | `27638f24` |
| Installed artifact smoke | Passed | `27638f24` |
| Python/CMake tooling | 17 checks passed, including actual missing-output regeneration | `345c075d`; unchanged test/subject bytes linked |

These are complete actual populations, not sums of focused reruns. The source
changes between gate runs were test-only. Exact gate-input and artifact guards
link the unchanged Engine, Core, renderer and smoke scopes to the current source.
The candidate, actual four-worker cohort, 45 prepared helpers and six AOT children
remain identical across the relevant runs. Existing incremental signatures reused
unchanged assets. No assembly, helper or unchanged-gate repetition was required
for the final test-only changes.

Earlier failed runs remain failed in the measurement record. Source `27638f24`
recorded 4,097 Core passes plus the obsolete F13 reader-boundary assertion, and
1,337 Flutter passes plus the ReDoc publication IO deadline. Source `eeebdd3f`
then passed the complete Core population but recorded 1,337 Flutter passes plus
an opaque-move completion poll failure. The corrected tests preserve semantic,
byte, history, policy and publication assertions. Twenty-four redundant final
completion flags across 21 tests now join their retained action Future through
the existing IO bridge. UI milestones, deliberately held-pending proofs,
network/cancellation deadlines and the whole-test timeout remain.

The current owned debug app completed one MCP hot reload: two of 2,396 libraries
in 715 ms. Its verified VM reported PID 3894585, Dart 3.13.4 and
`package:busyapi/main.dart`; no Dart runtime errors were reported, with errors
left uncleared. Normal `q` shutdown exited zero. All four exact owned processes
exited, the private-prefix scan was empty, and no termination signals were used.
Source, release, debug engine/cohorts, helpers, AOT and selected SDK guards passed.
Native dbind/Atk startup warnings remain in the raw log; this developer check
does not qualify accessibility or native input.

The durable handoff is under
`build/diagnostics/architecture-20261225/consolidated-recovery-final/`.
Full source IDs, raw commands, failures, exact scope links and worker hashes are
indexed in the [measurement record](architecture-recovery-measurements.json).
No release has been published or pushed.

## Structural measurements and remaining acceptance

The same four runtime areas contain 118,243 tracked Dart/TypeScript lines in
377 files. Baseline `7cc6ab6` contains 117,605 lines in 372 files; staged checkpoint
`0bf8a5a` contains 123,875 in 384. The actual change is +638 lines against the
original and −5,632 against the staged checkpoint. Engine source is 40,438 lines,
267 fewer than the original. The constant 1,164-line localization source is
reported separately. Tests and documentation are excluded from these code counts.
Ten original production modules are deleted and 15 local modules added. The
package manifests and lockfiles are unchanged. Whole-application net source
reduction against the original is not claimed.

The structural audit confirms absence of the history digest helper, all six
retired request RPC routes, old intermediate-owner symbols, seven Designer
full-analysis waits and the SourcePlan fork API. Live transition methods no
longer interpret JSON keys, and folding constructs no graph. Duplicate source
saving, Dart conversion interpretation, intermediate conversion text repair,
equivalent multipart reproof and uncompressed response copying are removed.
Real publication, confinement and language proofs remain.

Recorded JSON/YAML work probes remove 130 intermediate source rewrites and reduce
134 document constructions to two. The compiler constructs no document or graph.
A paired probe reduces 3,019 JSON projections to 1,926 for JSON and 2,118 for YAML,
retaining byte-identical outputs and manifests. External-example admissions fall
from seven to two for the same bytes. Their exact earlier source identities remain
recorded; these are work counts, not measurements of physical memory copying or
current native input latency.

An actual process-transport comparison on c33 reduces the analysis reply from
2,106,385 to 8,954 bytes and combined framed traffic from 14,716,202 to 10,521,532
bytes for the same 2,097,546-byte fixture. Exact explicit reads and semantic truth
vectors remain equal. Single-process peak RSS increased from 307,580 to
316,348 KiB; no memory improvement is claimed. The unchanged geometry probe visits
300 prefix chunks for 100 ordinary edits in either a 1,000- or 100,000-line fixture,
instead of 800 or 78,200 prefix entries. Line-break edits can still rebuild the
underlying line index; this is not a claim that every edit takes constant work.

An actual stream probe on `040243` sends a 1,048,579-byte body in 34 continuations
against a 2,097,450-byte capture: 1,402,731 bytes sent and 15,501 received, including
framing/base64 overhead. None carries full source or unfinished records, and an
ordinary analysis completes while an unfinished record is held. Peak Engine RSS
is 292,540 KiB in that single observation. No whole-app memory or latency
improvement follows from it.

The original native editing journey remains the acceptance blocker. Exact input
must survive Source/Design transitions, history, save, recovery and independent
reopening. Passing automated suites and removing repeated work do not qualify a
native journey that still loses input.

## Last executed native input reproduction — 2026-12-25

The original `--version 3.0.4 --format yaml --edit` journey ran once on the fresh
c33 release candidate with official Flutter 3.47.5. Title retained `edited 3.0.`
instead of `edited 3.0.4`. Save, history and reopening were not reached. The
original 430 source bytes, source capture, release bundle and guarded SDK inputs
stayed identical. The failure remains visible. No native typing retry was used to
obtain a chance pass, and no native input fix is inferred from the current changes.

The ordinary independent two-field fixture failed on both untouched official
SDKs, Flutter 3.47.5 and 3.50.1: each retained `ed` instead of `edited 3.2.1`.
A further single control using only the public separate-UI-thread policy retained
`edited 3.2.`. All used the same fixture and original driver's provider, pacing,
focus and deadlines; guarded source and SDK artifacts remained unchanged. The
policy is not adopted. These controls establish failures outside BusyAPI under
that driver, not equivalence to physical-keyboard input or a unique common cause.

A bounded trace paired 12 native/Dart text updates and found the final six GTK
character filters first entered 20.5–21.6 ms after Dart sent the old-client clear
and next-client selection. Native processing of those outgoing commands was not
observed. Responder completion, event scheduling and message delivery therefore
remain distinct possibilities. A read-only upstream follow-up did not verify a
matching Linux correction; this is not proof that none exists. No issue or comment
was posted, and no input ledger or reconstructed key stream was introduced.

The supported SDK remains official Flutter 3.47.5, framework
`6a19cca56475dbfba1478ee68d7bd0c2ef891da1`, engine
`af7e796e161ae0bb1ff0758c71a7105418bd9ded`, Dart 3.13.4. No SDK/vendor patch,
provider substitution, input throttling or native-failure waiver has been applied.
