import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:path/path.dart' as p;

import 'view_state.dart';
export 'view_state.dart';

class WorkspaceController extends ChangeNotifier {
  WorkspaceController(
    this.engine,
    this.locations, {
    PublicationStore? publications,
    RecoveryStore? recovery,
    Future<void> Function(String, Object)? viewStateWriter,
  }) : recovery =
           recovery ?? RecoveryStore(p.join(locations.state, 'recovery')),
       publications =
           publications ??
           PublicationStore(p.join(locations.state, 'publication')),
       _viewStateWriter = viewStateWriter ?? writePrivateJson;
  final EngineProcess engine;
  final StateLocations locations;
  final RecoveryStore recovery;
  final Future<void> Function(String, Object) _viewStateWriter;
  final Set<DocumentBuffer> _pendingRecovery = {};
  final Map<String, Object> _recoveryFieldVersions = {};
  Future<void>? _viewWriting;
  String? _pendingView;
  final PublicationStore publications;
  List<Map<String, dynamic>> interruptedPublications = [];
  BusyProject? project;
  String? root, active;
  String mode = 'Design';
  bool preview = false, checking = false, checkingSemantics = false;
  Map<String, dynamic>? analysis, lastGood;
  String? error;
  String? storageError;
  PropertySession? draft;
  FormSession? form, restoringForm;
  FormSession? _applyingForm;
  bool get formApplying => _applyingForm != null;
  bool get hasPendingFields =>
      (draft?.pending ?? false) || form != null || formApplying;
  final List<String> tabs = [];
  final List<NavigationView> history = [];
  int historyIndex = -1;
  final Map<String, Map<String, dynamic>> cached = {};
  List<String> recent = [];
  final Map<String, RootView> viewStates = {};
  Map<String, Object?> layoutState = {};
  final sourceFoldViews = <SourceLocation, List<String>>{};
  final referenceViews = <String, ReferenceViewState>{};
  final referenceObjects = <ReferenceObjectKey, Map<String, dynamic>>{};
  final referenceText = <ReferenceTextKey, Map<String, dynamic>>{};
  final schemaTrees = <SourceLocation, SchemaTreeView>{};
  final objectPages = <SourceLocation, Map<String, dynamic>>{};
  final filePresenceViews = <String, FilePresenceView>{};
  final Set<String> expandedReferences = {};
  Timer? _debounce, _monitor;
  int _context = 0;
  int? _governanceContext;
  bool get governanceRunning =>
      !disposed &&
      _governanceContext == _context &&
      (checking || checkingSemantics);
  void cancelGovernance() {
    if (governanceRunning) schedule(immediate: true);
  }

  int _opening = 0;
  Object? _pendingOpen;
  int _selection = 0;
  bool _disposed = false, _shuttingDown = false;
  Future<void>? _shutdown;
  bool get disposed => _disposed || _shuttingDown;
  int get navigationGeneration => _opening;
  int get resourceNavigationGeneration => _selection;
  // Intentional navigator activation is separate from reconciliation and
  // refactoring. A Reference pane consumes this command once; reparsing must
  // not retarget its independently chosen definition or reading position.
  ReferenceTarget? _referenceNavigation;
  int _semanticViewRevision = 0;
  int get semanticViewRevision => _semanticViewRevision;
  ReferenceTarget? consumeReferenceNavigation() {
    if (mode != 'Reference') return null;
    final target = _referenceNavigation;
    _referenceNavigation = null;
    return target?.location.root == root ? target : null;
  }

  String selectedPointer = '/info';
  String? selectedResource;
  ({String resource, String pointer, bool definition})? _selectedOccurrence;
  String? get selectedOccurrence => selectedLocation.occurrenceId;
  set selectedOccurrence(String? value) =>
      _selectedOccurrence = SourceLocation.fromOccurrence(
        root,
        selectedResource ?? root ?? '',
        selectedPointer,
        value,
      ).occurrence;
  ({BusyProject owner, SourceLocation location, String kind})?
  _designNavigation;
  String? get selectedObjectKind {
    final target = _designNavigation;
    return target != null &&
            identical(target.owner, project) &&
            target.location == selectedLocation.at(selectedPointer)
        ? target.kind
        : null;
  }

  final Map<String, Map<String, dynamic>> _savedViews = {};
  bool isSelected(Map<String, dynamic> item) =>
      selectedPointer == item['pointer'] &&
      (selectedResource ?? root) == item['resource'] &&
      (selectedOccurrence == null || selectedOccurrence == item['occurrence']);
  BufferStore? get store => project?.store;
  DocumentBuffer? get buffer => active == null ? null : store?.buffers[active];
  SpecificationContext? get specification =>
      projection?['specification'] == null
      ? null
      : SpecificationContext.fromJson(projection!['specification']);
  Map<String, dynamic>? get projection {
    final current =
            analysis?['projection'] as Map<String, dynamic>? ?? analysis,
        previous = lastGood;
    if (current?['info'] == null) return previous;
    if (current?['specification']?['declaredVersion'] !=
            previous?['specification']?['declaredVersion'] ||
        current?['specification']?['schemaDialect'] !=
            previous?['specification']?['schemaDialect']) {
      return current;
    }
    if (previous == null || current!['complete'] == true) return current;
    final operations = List<dynamic>.from(current['operations'] as List? ?? []);
    final keys = operations
        .map((v) => (v['resource'], v['pointer'], v['occurrence']))
        .toSet();
    for (final old in previous['operations'] as List? ?? []) {
      if (!keys.contains((
        old['resource'],
        old['pointer'],
        old['occurrence'],
      ))) {
        operations.add({
          ...Map<String, dynamic>.from(old as Map),
          'outdated': true,
        });
      }
    }
    return {...current, 'operations': operations};
  }

  bool get outdated =>
      analysis == null ||
      analysis?['info'] == null ||
      (projection?['operations'] as List? ?? []).any(
        (v) => v['outdated'] == true,
      );
  bool get designSafe => scopeSafe(projection?['info']);
  bool scopeSafe(
    dynamic item, {
    String? referenceField,
    String? authoredField,
    bool reviewedCopy = false,
    bool retainDraft = false,
    Map<String, dynamic>? feedback,
  }) {
    final eligibility = feedback ?? analysis;
    if ((referenceField != null && authoredField != null) ||
        (reviewedCopy && (referenceField != null || authoredField != null)) ||
        _disposed ||
        item is! Map ||
        eligibility?['status'] == 'unsupported' ||
        item['root'] != null && item['root'] != root) {
      return false;
    }
    final resource = item['resource'], buffer = store?.buffers[resource];
    if (resource is! String || Uri.parse(resource).scheme != 'file') {
      return false;
    }
    final fieldName = authoredField ?? referenceField;
    final field = fieldName == null
        ? null
        : (item['fields'] as List? ?? const [])
              .whereType<Map>()
              .where((field) => field['name'] == fieldName)
              .firstOrNull;
    if (fieldName != null &&
        (field == null ||
            field['prohibited'] == true ||
            (field['blockedBy'] as List? ?? const []).isNotEmpty ||
            field['target'] is Map && field['target']['shared'] == true ||
            referenceField != null && field['referenceSelector'] != true)) {
      return false;
    }
    // An inline field retains its owned draft while checking/rebinding. It
    // cannot acquire a different field capability or retarget source ownership.
    final retained =
        retainDraft &&
        authoredField != null &&
        draft?.root == root &&
        draft?.buffer == resource &&
        draft?.pointer == item['pointer'] &&
        buffer != null &&
        buffer.generation == draft?.generation;
    if (((feedback == null && checking) || eligibility == null) && !retained) {
      return false;
    }
    final ownedCopy = reviewedCopy && item['reviewedCopySource'] is Map;
    final nodeKind = ownedCopy
        ? item['reviewedCopySource']['nodeKind']
        : item['nodeKind'];
    if (item['outdated'] == true && !retained ||
        item['syntaxSafe'] != true ||
        item['shared'] == true && !ownedCopy ||
        !const ['object', 'array', 'boolean'].contains(nodeKind)) {
      return false;
    }
    // Capturing unpublished text must survive a scheduled check clearing its
    // feedback. Mutations still call this without retainDraft at final dispatch.
    if (retained && eligibility == null) return true;
    final current = (eligibility?['resources'] as List? ?? [])
        .where((r) => r['id'] == resource)
        .firstOrNull;
    if (!retained &&
        (current == null ||
            current['generation'] != item['generation'] ||
            buffer != null &&
                (buffer.generation != item['generation'] ||
                    buffer.sourceIdentity != current['identity']))) {
      return false;
    }
    // The engine owns diagnostic/reference eligibility. Native controls only
    // query its captured restrictions at the selected source scope or field.
    final restrictions = eligibility?['authoring'];
    if (restrictions is! Map ||
        restrictions.containsKey(resource) && restrictions[resource] == null) {
      return false;
    }
    final ownerPointer = item['pointer'] as String;
    final pointer = authoredField == null
        ? ownerPointer
        : '$ownerPointer/${authoredField.replaceAll('~', '~0').replaceAll('/', '~1')}';
    final repair = referenceField == null
        ? null
        : '$ownerPointer/${referenceField.replaceAll('~', '~0').replaceAll('/', '~1')}';
    return !(restrictions[resource] as List? ?? const []).any(
      (at) =>
          at != repair &&
          (at.isEmpty ||
              at == pointer ||
              at.startsWith('$pointer/') ||
              pointer.startsWith('$at/')),
    );
  }

  Future<void> initialize() async {
    await locations.prepare();
    try {
      final v = jsonDecode(
        await File(p.join(locations.config, 'preferences.json')).readAsString(),
      );
      recent = List<String>.from(v['recent'] ?? []).take(12).toList();
    } on Object {
      /* No persisted preferences yet. */
    }
    try {
      final f = File(p.join(locations.state, 'views.json'));
      if (await f.length() > 1024 * 1024) return;
      final data = jsonDecode(await f.readAsString());
      if (data['version'] == 1) {
        for (final e in (data['projects'] as Map).entries.take(12)) {
          _savedViews[e.key as String] = Map<String, dynamic>.from(
            e.value as Map,
          );
        }
      }
    } on Object {
      /* Missing/corrupt state never changes project files. */
    }
  }

  Future<void> remember() => writePrivateJson(
    p.join(locations.config, 'preferences.json'),
    {'version': 1, 'recent': recent.take(12).toList()},
  );

  void _captureRootView() {
    if (root == null) return;
    viewStates[root!] = (
      location: selectedLocation,
      mode: mode,
      active: active,
      preview: preview,
    );
  }

  // Storage codecs run only when capturing/restoring workspace preferences.
  // Ordinary views and source transitions use the typed locations above.
  Map<String, Object?> _layoutRecord() => {
    ...layoutState,
    if (sourceFoldViews.isNotEmpty)
      'sourceFolds': {
        for (final e in sourceFoldViews.entries)
          jsonEncode([e.key.root, e.key.resource]): e.value,
      },
    if (referenceViews.isNotEmpty)
      'nativeReference': {
        for (final e in referenceViews.entries)
          jsonEncode([e.key]): {
            'query': e.value.query,
            'scroll': e.value.scroll,
            'detail': e.value.detail?.toJson(),
            'trail': e.value.trail.map((target) => target.toJson()).toList(),
          },
      },
    if (referenceObjects.isNotEmpty)
      'referenceObjects': {
        for (final e in referenceObjects.entries)
          jsonEncode([
            e.key.location.root,
            e.key.location.resource,
            e.key.location.pointer,
            e.key.data,
            e.key.location.occurrenceId,
          ]): e.value,
      },
    if (referenceText.isNotEmpty)
      'referenceText': {
        for (final e in referenceText.entries)
          jsonEncode([
            e.key.location.root,
            e.key.location.resource,
            e.key.location.pointer,
            e.key.format,
          ]): e.value,
      },
    if (schemaTrees.isNotEmpty)
      'schemaTrees': {
        for (final e in schemaTrees.entries)
          jsonEncode([e.key.root, e.key.resource, e.key.pointer]): {
            'expanded': e.value.expanded.toList(),
            'counts': e.value.counts,
            'selection': e.value.selection,
            'scroll': e.value.scroll,
          },
      },
    if (objectPages.isNotEmpty)
      'objectPages': {
        for (final e in objectPages.entries)
          '${e.key.root}#${e.key.resource}#${e.key.pointer}': e.value,
      },
    if (filePresenceViews.isNotEmpty)
      'filePresenceViews': {
        for (final e in filePresenceViews.entries)
          e.key: {
            ...e.value.location.toJson(),
            'tab': e.value.tab,
            'active': e.value.active,
            'selected': e.value.selected,
            'navigation': e.value.navigation,
            'fallback': e.value.fallback,
          },
      },
  };

  void _restoreLayout(Map<String, Object?> saved) {
    layoutState = Map.of(saved);
    Map entries(String name) =>
        layoutState.remove(name) is Map ? saved[name] as Map : const {};
    List? key(Object? value, int length) {
      try {
        final parts = jsonDecode(value as String);
        return parts is List && parts.length == length ? parts : null;
      } on Object {
        return null;
      }
    }

    double scroll(Object? value) => value is num && value.isFinite
        ? value.toDouble().clamp(0, 10000000)
        : 0;
    ReferenceTarget? target(Object? value, String root) =>
        value is Map ? ReferenceTarget.fromJson(value, root: root) : null;
    for (final e in entries('sourceFolds').entries) {
      final parts = key(e.key, 2);
      if (parts != null &&
          parts[0] is String &&
          parts[1] is String &&
          e.value is List) {
        sourceFoldViews[SourceLocation(parts[0], parts[1], '')] =
            (e.value as List).whereType<String>().take(20000).toList();
      }
    }
    for (final e in entries('nativeReference').entries) {
      final parts = key(e.key, 1);
      if (parts == null || parts[0] is! String || e.value is! Map) continue;
      final value = e.value as Map, root = parts[0] as String;
      try {
        referenceViews[root] = (
          query: value['query'] as String? ?? '',
          scroll: scroll(value['scroll']),
          detail: target(value['detail'], root),
          trail: [
            for (final item
                in (value['trail'] is List ? value['trail'] as List : const [])
                    .take(64))
              ?target(item, root),
          ],
        );
      } on Object {
        /* Invalid private preferences do not acquire source authority. */
      }
    }
    for (final e in entries('referenceObjects').entries) {
      final parts = key(e.key, 5) ?? key(e.key, 4);
      if (parts == null ||
          parts[0] is! String ||
          parts[1] is! String ||
          parts[2] is! String ||
          parts.length == 5 && parts[4] != null && parts[4] is! String ||
          e.value is! Map) {
        continue;
      }
      referenceObjects[(
        location: SourceLocation.fromOccurrence(
          parts[0],
          parts[1],
          parts[2],
          parts.length == 5 ? parts[4] as String? : null,
        ),
        data: parts[3] == true,
      )] = Map<String, dynamic>.from(e.value as Map)
        ..remove('occurrence');
    }
    for (final e in entries('referenceText').entries) {
      final parts = key(e.key, 4);
      if (parts != null && parts.every((v) => v is String) && e.value is Map) {
        referenceText[(
          location: SourceLocation(parts[0], parts[1], parts[2]),
          format: parts[3],
        )] = Map<String, dynamic>.from(
          e.value as Map,
        );
      }
    }
    for (final e in entries('schemaTrees').entries) {
      final parts = key(e.key, 3);
      if (parts == null ||
          !parts.every((v) => v is String) ||
          e.value is! Map) {
        continue;
      }
      final value = e.value as Map;
      schemaTrees[SourceLocation(parts[0], parts[1], parts[2])] = (
        expanded:
            (value['expanded'] is List ? value['expanded'] as List : const [])
                .whereType<String>()
                .take(4096)
                .toSet(),
        counts: {
          for (final e
              in (value['counts'] is Map ? value['counts'] as Map : const {})
                  .entries)
            if (e.key is String && e.value is int)
              e.key as String: (e.value as int).clamp(0, 400000),
        },
        scroll: scroll(value['scroll']),
        selection: value['selection'] is String
            ? value['selection'] as String
            : null,
      );
    }
    for (final e in entries('objectPages').entries) {
      if (e.key is! String || e.value is! Map) continue;
      final parts = (e.key as String).split('#');
      if (parts.length < 3) continue;
      objectPages[SourceLocation(parts[0], parts[1], parts.skip(2).join('#'))] =
          Map<String, dynamic>.from(e.value as Map);
    }
    for (final e in entries('filePresenceViews').entries) {
      if (e.key is! String || e.value is! Map) continue;
      final value = e.value as Map;
      try {
        filePresenceViews[e.key] = (
          location: SourceLocation.fromJson({...value, 'resource': e.key}),
          tab: value['tab'] as int,
          active: value['active'] == true,
          selected: value['selected'] == true,
          navigation: value['navigation'] as int,
          fallback: value['fallback'] as String?,
        );
      } on Object {
        /* A corrupt remembered tab cannot select a source. */
      }
    }
  }

  Future<void> persistView() async {
    final captured = project;
    if (captured == null) return;
    _captureRootView();
    _savedViews[captured.location] = {
      'layout': _layoutRecord(),
      'expandedReferences': expandedReferences.take(2048).toList(),
      'root': root,
      'active': active,
      'tabs': tabs.take(128).toList(),
      'mode': mode,
      'preview': preview,
      'roots': {
        for (final entry in viewStates.entries)
          entry.key: {
            ...entry.value.location.toJson(),
            'mode': entry.value.mode,
            'active': entry.value.active,
            'preview': entry.value.preview,
          },
      },
      'buffers': {
        for (final b in captured.store.fileBuffers.where(
          (b) => b.present || b.dirty,
        ))
          b.id: {
            'base': b.selection.base,
            'extent': b.selection.extent,
            'scroll': b.scroll,
          },
      },
    };
    while (_savedViews.length > 12) {
      _savedViews.remove(_savedViews.keys.first);
    }
    final payload = jsonEncode({'version': 1, 'projects': _savedViews});
    if (utf8.encode(payload).length > 1024 * 1024) {
      throw CoreFailure(
        'view.limit',
        'View state exceeds its private storage budget; prior state was retained',
      );
    }
    // Freeze before yielding: maps in later view captures remain mutable.
    // Only one write and one replacement payload can be pending. Every joined
    // caller waits until the latest capture is durable, including shutdown.
    _pendingView = payload;
    final writing = _viewWriting;
    if (writing != null) return writing;
    final completion = Completer<void>();
    _viewWriting = completion.future;
    unawaited(() async {
      try {
        while (_pendingView != null) {
          final next = _pendingView!;
          _pendingView = null;
          await _viewStateWriter(
            p.join(locations.state, 'views.json'),
            jsonDecode(next) as Object,
          );
        }
        // Clear synchronously before notifying joined callers; a new capture
        // must not join an already completed drain and remain unwritten.
        _viewWriting = null;
        completion.complete();
      } on Object catch (error, stack) {
        _pendingView = null;
        _viewWriting = null;
        completion.completeError(error, stack);
      }
    }());
    return completion.future;
  }

  Future<void> _restoreView(BusyProject captured, int opening) async {
    final saved = _savedViews[captured.location];
    if (saved == null) return;
    bool current() =>
        !disposed && identical(project, captured) && _opening == opening;
    if (saved['layout'] is Map) {
      _restoreLayout(Map<String, Object?>.from(saved['layout']));
    }
    expandedReferences
      ..clear()
      ..addAll(
        (saved['expandedReferences'] as List? ?? []).whereType<String>().take(
          2048,
        ),
      );
    if (saved['roots'] is Map) {
      for (final entry in (saved['roots'] as Map).entries) {
        if (captured.roots.any((r) => r.id == entry.key) &&
            entry.value is Map) {
          final value = entry.value as Map;
          viewStates[entry.key] = (
            location: SourceLocation.fromJson({
              ...value,
              'resource': value['resource'] ?? entry.key,
              'pointer': value['pointer'] ?? '/info',
            }, root: entry.key),
            active: value['active'] as String?,
            mode: value['mode'] as String? ?? 'Design',
            preview: value['preview'] == true,
          );
        }
      }
    }
    for (final id in (saved['tabs'] as List? ?? []).take(128)) {
      if (!current()) return;
      try {
        final uri = Uri.parse(id as String);
        if (uri.scheme != 'file' ||
            !p.isWithin(captured.access.boundary, uri.toFilePath())) {
          continue;
        }
        final b = await captured.buffer(id);
        if (!current()) return;
        final state = saved['buffers']?[id];
        if (state is Map) {
          int clamp(dynamic n) => n is int ? n.clamp(0, b.text.length) : 0;
          b.selection = SourceSelection(
            clamp(state['base']),
            clamp(state['extent']),
          );
          final scroll = state['scroll'];
          b.scroll = scroll is num && scroll.isFinite && scroll >= 0
              ? scroll.toDouble()
              : 0;
        }
        if (!tabs.contains(id)) tabs.add(id);
      } on Object {
        /* Missing/unsafe resources are not restored. */
      }
    }
    if (!current()) return;
    if (['Design', 'Source', 'Reference'].contains(saved['mode'])) {
      mode = saved['mode'];
    }
    preview = saved['preview'] == true;
    final selected = saved['root'];
    if (captured.roots.any((r) => r.id == selected)) await selectRoot(selected);
    if (!current()) return;
    final selectedFile = saved['active'];
    if (tabs.contains(selectedFile)) await openFile(selectedFile);
  }

  Future<void> open(
    String path, {
    bool Function()? cancelled,
    Map<String, dynamic>? recovering,
  }) async {
    if (disposed) throw CoreFailure('workspace.closed', 'Workspace is closed');
    final attempt = Object();
    _pendingOpen = attempt;
    bool superseded() =>
        disposed ||
        !identical(_pendingOpen, attempt) ||
        (cancelled?.call() ?? false);
    void requireAttempt() {
      if (superseded()) {
        throw CoreFailure(
          'open.cancelled',
          'Project opening was cancelled or superseded',
        );
      }
    }

    BusyProject? prepared;
    late BusyProject next;
    late List<Map<String, dynamic>> pendingPublications;
    String? initialRoot, initialResource;
    try {
      next = await BusyProject.open(path, engine, cancelled: superseded);
      prepared = next;
      requireAttempt();
      if (recovering != null) {
        await next.buffer(recovering['id'] as String, recovery: recovering);
      }
      // Acquire the initial resource before relinquishing the previous owner.
      if (next.roots.length == 1) {
        final selected = next.roots.single.id;
        try {
          await next.buffer(selected);
          initialRoot = selected;
          initialResource = selected;
        } on Object catch (failure) {
          if (failure is! FileSystemException &&
              !(failure is CoreFailure && failure.code.startsWith('access.'))) {
            rethrow;
          }
          next.discoveryFailure ??= failure.toString();
          final manifest = Uri.file(
            p.join(next.access.boundary, 'busyapi.yaml'),
          ).toString();
          await next.buffer(manifest);
          initialResource = manifest;
        }
      }
      requireAttempt();
      pendingPublications = await publications.inspect(next);
      requireAttempt();
      while (true) {
        await _saving;
        requireAttempt();
        final previous = project;
        final generations = <DocumentBuffer, int>{
          for (final buffer
              in previous?.store.fileBuffers ?? const <DocumentBuffer>[])
            buffer: buffer.generation,
        };
        final pending = _fieldInputIdentity();
        await persist(all: true);
        await persistView();
        requireAttempt();
        if (identical(project, previous) &&
            generations.length == (previous?.store.fileBuffers.length ?? 0) &&
            generations.entries.every(
              (entry) => entry.key.generation == entry.value,
            ) &&
            pending == _fieldInputIdentity()) {
          break;
        }
      }
    } on Object {
      prepared?.close();
      rethrow;
    } finally {
      if (identical(_pendingOpen, attempt)) _pendingOpen = null;
    }
    // Only adoption changes the active navigation/analysis generation. A failed
    // attempt never invalidates a usable workspace or its outstanding analysis.
    final opening = ++_opening;
    _context++;
    _selection++;
    _debounce?.cancel();
    _monitor?.cancel();
    checking = false;
    checkingSemantics = false;
    if (project case final previous?) {
      publications.releaseProject(previous);
      recovery.releaseProject(previous.recoveryOwner);
      previous.close();
    }
    project = next;
    _pendingRecovery.clear();
    _recoveryFieldVersions.clear();
    next.onResourcesRefreshed = (refreshed) {
      if (!identical(project, next) || disposed) return;
      for (final id in refreshed.roots) {
        cached.remove(id);
      }
      if (refreshed.roots.contains(root ?? active)) schedule();
      if (refreshed.resources.isNotEmpty) notifyListeners();
    };
    next.onBuffersChanged = (buffers) {
      if (identical(project, next)) _pendingRecovery.addAll(buffers);
    };
    bool current() =>
        !disposed && identical(project, next) && opening == _opening;
    next.acceptsBufferReload = (buffer) =>
        !disposed &&
        identical(project, next) &&
        ![
          form,
          _applyingForm,
          restoringForm,
        ].any((session) => session?.target.buffer == buffer.id) &&
        !(draft?.buffer == buffer.id && (draft!.pending || draft!.composing));
    error = next.discoveryFailure;
    root = null;
    active = null;
    analysis = null;
    lastGood = null;
    draft = null;
    form = null;
    restoringForm = null;
    tabs.clear();
    history.clear();
    historyIndex = -1;
    cached.clear();
    viewStates.clear();
    _referenceNavigation = null;
    _designNavigation = null;
    layoutState = {};
    sourceFoldViews.clear();
    referenceViews.clear();
    referenceObjects.clear();
    referenceText.clear();
    schemaTrees.clear();
    objectPages.clear();
    filePresenceViews.clear();
    expandedReferences.clear();
    selectedResource = null;
    selectedOccurrence = null;
    recent
      ..remove(path)
      ..insert(0, path);
    try {
      await remember();
    } on Object catch (failure) {
      if (current()) storageError = failure.toString();
    }
    if (!current()) return;
    if (initialRoot != null) {
      await selectRoot(initialRoot);
    } else if (initialResource != null) {
      _activateFile(initialResource);
      mode = 'Source';
      schedule(immediate: true);
    } else if (next.roots.isEmpty && next.files.isNotEmpty) {
      await openFile(Uri.file(next.files.first).toString());
      if (!current()) return;
      mode = 'Source';
      schedule(immediate: true);
    }
    if (!current()) return;
    interruptedPublications = pendingPublications;
    if (!current()) return;
    try {
      await _restoreView(next, opening);
    } on Object catch (failure) {
      if (current()) error = failure.toString();
    }
    if (!current()) return;
    _monitor?.cancel();
    _monitor = Timer.periodic(const Duration(seconds: 30), (_) => _pollDisk());
    unawaited(
      next
          .populateFileBrowser(cancelled: () => !current())
          .then((_) {
            if (current()) notifyListeners();
          })
          .catchError((Object failure) {
            if (current()) {
              error = failure.toString();
              notifyListeners();
            }
          }),
    );
    notifyListeners();
  }

  bool _polling = false;
  Future<void> pollDisk({bool reconcile = true}) async {
    if (disposed || _polling) return;
    final captured = project;
    if (captured == null) return;
    _polling = true;
    try {
      await captured.refreshResources(reconcile: reconcile);
    } finally {
      _polling = false;
      if (!disposed &&
          identical(project, captured) &&
          captured.hasPendingDiskChanges) {
        scheduleMicrotask(() => pollDisk(reconcile: false));
      }
    }
  }

  Future<void> _pollDisk() => pollDisk(reconcile: false);

  Future<bool> selectRoot(String id, {String? resource}) async {
    final captured = project, navigation = _opening, selection = ++_selection;
    final previousRoot = root;
    bool currentSelection() =>
        !_disposed &&
        identical(project, captured) &&
        navigation == _opening &&
        selection == _selection &&
        root == previousRoot;
    if (captured == null) return false;
    Future<bool> configured() async {
      final choices = await captured.configuredRoots(
        onResourceRefreshed: (_) {
          if (currentSelection()) notifyListeners();
        },
      );
      if (!currentSelection()) return false;
      if (!choices.any((choice) => choice.id == id)) {
        throw CoreFailure(
          'root.unconfigured',
          'This contract is no longer a configured project root; choose a current root or reopen the intended contract',
        );
      }
      return true;
    }

    // Preserve the established synchronous flush-entry ordering. Configuration
    // I/O must not run ahead of captured fields/composition during navigation.
    if (!await flush()) {
      throw CoreFailure('draft.pending', 'Pending fields block root selection');
    }
    if (_disposed ||
        !identical(project, captured) ||
        navigation != _opening ||
        selection != _selection) {
      return false;
    }
    if (!await configured()) return false;
    var destination = resource ?? viewStates[id]?.active ?? id;
    try {
      await captured.buffer(destination);
    } on Object {
      if (!currentSelection()) return false;
      if (destination == id) rethrow;
      destination = id;
      await captured.buffer(destination);
    }
    if (!currentSelection()) return false;
    // Keep the original root, resource and field owner together throughout
    // acquisition. Late input must commit there before the transition is visible.
    final flushed = await flush();
    if (!currentSelection()) return false;
    if (!flushed || hasPendingFields) {
      throw CoreFailure('draft.pending', 'Pending fields block root selection');
    }
    if (root != id) _captureRootView();
    _context++;
    root = id;
    selectedPointer = viewStates[id]?.location.pointer ?? '/info';
    selectedResource = viewStates[id]?.location.resource ?? id;
    selectedOccurrence = viewStates[id]?.location.occurrenceId;
    mode = viewStates[id]?.mode ?? mode;
    preview = viewStates[id]?.preview ?? preview;
    final saved = cached[id];
    if (saved != null &&
        !(saved['resources'] as List? ?? []).every((r) {
          final b = store?.buffers[r['id']];
          return b != null
              ? b.generation == r['generation']
              : project!.resourceFingerprints[r['id']]?.identity ==
                    r['identity'];
        })) {
      cached.remove(id);
    }
    analysis = cached[id];
    lastGood = analysis;
    _activateFile(destination);
    if (disposed ||
        !identical(project, captured) ||
        navigation != _opening ||
        root != id ||
        selection != _selection) {
      return false;
    }
    schedule(immediate: true);
    return true;
  }

  Future<void> openFile(String id) async {
    final selection = ++_selection;
    final capturedProject = project, capturedRoot = root, navigation = _opening;
    if (!await flush()) {
      throw CoreFailure('draft.pending', 'Pending fields block navigation');
    }
    if (_disposed ||
        capturedProject == null ||
        !identical(project, capturedProject)) {
      return;
    }
    if (selection != _selection) return;
    await capturedProject.buffer(id);
    // The mounted Design fields still own their session during file I/O.
    // Commit input received during the read before releasing that session.
    if (_disposed ||
        !identical(project, capturedProject) ||
        root != capturedRoot ||
        navigation != _opening ||
        selection != _selection) {
      return;
    }
    final flushed = await flush();
    if (_disposed ||
        !identical(project, capturedProject) ||
        root != capturedRoot ||
        navigation != _opening ||
        selection != _selection) {
      return;
    }
    if (!flushed || hasPendingFields) {
      throw CoreFailure('draft.pending', 'Pending fields block navigation');
    }
    _activateFile(id);
  }

  void _activateFile(String id, {PropertySession? retainedDraft}) {
    active = id;
    if (!tabs.contains(id)) tabs.add(id);
    final entry = (location: selectedLocation, active: id, mode: mode);
    if (historyIndex < 0 || history[historyIndex] != entry) {
      if (historyIndex + 1 < history.length) {
        history.removeRange(historyIndex + 1, history.length);
      }
      history.add(entry);
      if (history.length > 200) history.removeAt(0);
      historyIndex = history.length - 1;
    }
    draft = retainedDraft;
    notifyListeners();
  }

  Future<void> openProjectConfiguration() async {
    final owner = project, selectedRoot = root, navigation = _opening;
    final resource = owner?.configurationResource;
    if (_disposed || owner == null || resource == null) return;
    await openFile(resource);
    if (_disposed ||
        !identical(project, owner) ||
        _opening != navigation ||
        root != selectedRoot ||
        active != resource) {
      return;
    }
    selectedPointer = '';
    selectedResource = resource;
    selectedOccurrence = null;
    setMode('Source');
  }

  Future<void> navigateHistory(int delta) async {
    final captured = project, navigation = _opening, capturedRoot = root;
    final selection = ++_selection;
    if (!await flush() ||
        _disposed ||
        captured == null ||
        !identical(project, captured) ||
        navigation != _opening ||
        selection != _selection ||
        root != capturedRoot) {
      return;
    }
    final index = historyIndex + delta;
    if (index < 0 || index >= history.length) return;
    final entry = history[index];
    final nextRoot = entry.location.root;
    final resource = entry.active;
    await captured.buffer(resource);
    bool current() =>
        !_disposed &&
        identical(project, captured) &&
        navigation == _opening &&
        selection == _selection &&
        root == capturedRoot;
    if (!current()) return;
    final flushed = await flush();
    if (!current()) return;
    if (!flushed || hasPendingFields) {
      throw CoreFailure('draft.pending', 'Pending fields block navigation');
    }
    if (nextRoot != root) {
      root = nextRoot;
      analysis = nextRoot == null ? null : cached[nextRoot];
      lastGood = analysis;
    }
    draft = null;
    active = resource;
    selectedResource = entry.location.resource;
    selectedOccurrence = entry.location.occurrenceId;
    if (!tabs.contains(active)) tabs.add(active!);
    selectedPointer = entry.location.pointer;
    mode = entry.mode;
    if (mode == 'Reference') {
      _referenceNavigation = ReferenceTarget(selectedLocation);
    }
    historyIndex = index;
    schedule(immediate: true);
    notifyListeners();
  }

  Future<void> selectObject(Map<String, dynamic> item) async {
    if (!await flush()) {
      throw CoreFailure('draft.pending', 'Pending fields block navigation');
    }
    final captured = project, selectedRoot = root;
    if (_disposed || item['root'] != null && item['root'] != root) return;
    final resource = item['resource'], pointer = item['pointer'];
    if (captured == null ||
        selectedRoot == null ||
        resource is! String ||
        pointer is! String) {
      throw CoreFailure(
        'navigation.target',
        'The selected object has no current root or source identity',
      );
    }
    selectedPointer = pointer;
    selectedResource = resource;
    selectedOccurrence = item['occurrence'];
    await openFile(resource);
    if (_disposed ||
        !identical(project, captured) ||
        root != selectedRoot ||
        active != item['resource']) {
      return;
    }
    if (mode == 'Source') {
      final range = item['range'] as List;
      buffer!.selection = SourceSelection(range[0], range[0]);
    }
    final kind = item['objectKind'] ?? item['kind'];
    if (mode == 'Reference') {
      _referenceNavigation = ReferenceTarget.fromJson({
        ...item,
        'root': selectedRoot,
        'data': false,
        if (kind is String) 'kind': kind,
      });
    }
    _designNavigation =
        kind is String &&
            !const [
              'data',
              'reference',
              'component',
              'definition',
              'usage',
            ].contains(kind)
        ? (
            owner: captured,
            location: SourceLocation(selectedRoot, resource, pointer),
            kind: kind,
          )
        : null;
    notifyListeners();
  }

  /// Read-side collection can reload a clean resource before its long-running
  /// adapter completes. Notify only this still-mounted project owner, including
  /// a Source view in another root; cancellation cannot suppress that reload.
  void resourceRefreshed(BusyProject owner, String resource) {
    if (disposed || !identical(project, owner)) return;
    _invalidateResource(resource);
    schedule();
  }

  ProjectSearch projectSearch(BusyProject owner) => ProjectSearch(
    owner,
    onResourceRefreshed: (resource) {
      // Collection can reload a clean buffer while another Source view is
      // mounted. Notify that owner even if the search route was just cancelled.
      resourceRefreshed(owner, resource);
    },
  );

  SemanticSearchJob semanticSearch(BusyProject owner) => owner.semanticSearch(
    onResourceRefreshed: (resource) {
      resourceRefreshed(owner, resource);
    },
  );

  SourceAssistanceJob sourceAssistance(
    BusyProject owner,
    String root,
    String resource,
    SourceSelection selection,
  ) => owner.sourceAssistance(
    root,
    resource,
    selection,
    onResourceRefreshed: (resource) {
      resourceRefreshed(owner, resource);
    },
  );

  SourceLocation get selectedLocation => SourceLocation(
    root,
    selectedResource ?? root ?? '',
    selectedPointer,
    occurrence: _selectedOccurrence,
  );
  set selectedLocation(SourceLocation value) {
    selectedResource = value.resource;
    selectedPointer = value.pointer;
    _selectedOccurrence = value.occurrence;
  }

  List<String> sourceFolds(String root, String resource) =>
      sourceFoldViews[SourceLocation(root, resource, '')] ?? const [];

  void rememberSourceFolds(
    BusyProject owner,
    String root,
    String resource,
    List<String> pointers, {
    int? viewRevision,
  }) {
    if (disposed ||
        !identical(project, owner) ||
        viewRevision != null && viewRevision != semanticViewRevision) {
      return;
    }
    sourceFoldViews[SourceLocation(root, resource, '')] = pointers
        .take(20000)
        .toList();
    while (sourceFoldViews.length > 128) {
      sourceFoldViews.remove(sourceFoldViews.keys.first);
    }
  }

  Future<void> replaceProjectSearch(
    BusyProject owner,
    SearchSnapshot snapshot,
    String replacement,
  ) async {
    final navigation = _opening;
    bool current() =>
        !disposed && identical(project, owner) && navigation == _opening;
    if (!current()) {
      throw CoreFailure(
        'search.owner',
        'The search belongs to another workspace',
      );
    }
    if (!await flush()) {
      throw CoreFailure(
        'draft.pending',
        'Resolve pending fields before replacement',
      );
    }
    if (!current()) {
      throw CoreFailure(
        'search.owner',
        'The workspace changed before replacement',
      );
    }
    snapshot.replace(owner.store, replacement);
    for (final resource in snapshot.resources) {
      _invalidateResource(resource['id'] as String);
    }
    try {
      await persist();
    } on Object {
      if (current()) {
        schedule(immediate: true);
        notifyListeners();
      }
      throw CoreFailure(
        'search.applied.recovery',
        'Replacement was applied to buffers, but its recovery checkpoint failed',
      );
    }
    if (!current()) return;
    schedule(immediate: true);
    notifyListeners();
  }

  Future<RefactoringPlan> planReferenceSelection(
    BusyProject owner,
    ReferenceChoicePage page,
    int index, {
    String? requestId,
    bool Function()? cancelled,
  }) async {
    final navigation = _opening;
    bool current() =>
        !disposed && identical(project, owner) && _opening == navigation;
    if (!current()) {
      throw CoreFailure(
        'refactor.owner',
        'The captured workspace is no longer open',
      );
    }
    final generations = {
      for (final b in owner.store.buffers.values) b.id: b.generation,
    };
    try {
      return await owner.planReferenceSelection(
        page,
        index,
        requestId: requestId,
        cancelled: () => !current() || cancelled?.call() == true,
      );
    } finally {
      // Snapshot collection may reload a clean open resource before rejecting
      // a stale choice. Existing Source owners must observe that real reload.
      if (current() &&
          owner.store.buffers.values.any(
            (b) => generations[b.id] != b.generation,
          )) {
        cached.clear();
        schedule(immediate: true);
        notifyListeners();
      }
    }
  }

  Future<RefactoringPlan> planDiagnosticFix(
    BusyProject owner,
    Map<String, dynamic> diagnostic, {
    required String contextSnapshot,
    required String fix,
    String? requestId,
    bool Function()? cancelled,
  }) async {
    final navigation = _opening, selectedRoot = root;
    bool current() =>
        !disposed &&
        identical(project, owner) &&
        _opening == navigation &&
        root == selectedRoot &&
        !(cancelled?.call() ?? false);
    if (!current() ||
        diagnostic['root'] != selectedRoot ||
        !await flush() ||
        !current()) {
      throw CoreFailure(
        'fix.owner',
        'The diagnostic workspace changed or has pending fields',
      );
    }
    final generations = {
      for (final b in owner.store.buffers.values) b.id: b.generation,
    };
    try {
      return await owner.planDiagnosticFix(
        diagnostic,
        contextSnapshot: contextSnapshot,
        fix: fix,
        requestId: requestId,
        cancelled: () => !current(),
      );
    } finally {
      if (!disposed &&
          identical(project, owner) &&
          owner.store.buffers.values.any(
            (b) => generations[b.id] != b.generation,
          )) {
        cached.clear();
        schedule(immediate: true);
        notifyListeners();
      }
    }
  }

  Future<void> applyRefactoring(BusyProject owner, RefactoringPlan plan) async {
    final navigation = _opening;
    bool current() =>
        !disposed && identical(project, owner) && navigation == _opening;
    if (!current() || !await flush() || !current()) {
      throw CoreFailure(
        'refactor.owner',
        'Resolve pending input in the captured workspace before applying',
      );
    }
    Set<String> changed;
    try {
      changed = await owner.applyRefactoring(plan, current: current);
    } finally {
      // Freshness checks may reload a clean resource even when the proposal is
      // rejected. Mounted Source owners must observe that independent reload.
      if (current()) {
        cached.clear();
        schedule(immediate: true);
        notifyListeners();
      }
    }
    if (!current()) return;
    if (changed.isNotEmpty) {
      _followSemanticTransitions(plan.transitions);
      if (identical(form, _applyingForm)) form = null;
    }
    draft = null;
    try {
      await persist();
      await persistView();
    } on Object {
      if (current()) notifyListeners();
      throw CoreFailure(
        'refactor.applied.recovery',
        'Refactoring was applied to buffers, but its recovery checkpoint failed',
      );
    }
    if (current()) notifyListeners();
  }

  Future<FileDeletionPlan> planFileDeletion(
    BusyProject owner,
    String resource,
  ) => _planFileImpact(
    owner,
    (refreshed) =>
        owner.planFileDeletion(resource, onResourceRefreshed: refreshed),
  );

  Future<RootRemovalPlan> planRootRemoval(
    BusyProject owner,
    ProjectRoot declaration,
  ) => _planFileImpact(
    owner,
    (refreshed) => owner.planRootRemoval(
      declaration.name,
      declaration.id,
      onResourceRefreshed: refreshed,
    ),
  );

  Future<FileMovePlan> planFileMove(
    BusyProject owner,
    String resource,
    String destination, {
    bool retainIdentity = false,
  }) => _planFileImpact(
    owner,
    (refreshed) => owner.planFileMove(
      resource,
      destination,
      retainIdentity: retainIdentity,
      onResourceRefreshed: refreshed,
    ),
  );

  Future<FileCreationPlan> planComponentExtractionToFile(
    BusyProject owner,
    Map<String, Object?> target,
    String name,
    String destination,
  ) => _planFileImpact(
    owner,
    (refreshed) => owner.planComponentExtractionToFile(
      target,
      name,
      destination,
      onResourceRefreshed: refreshed,
    ),
  );

  Future<T> _planFileImpact<T>(
    BusyProject owner,
    Future<T> Function(void Function(String resource)) prepare,
  ) async {
    final opening = _opening;
    bool current() =>
        !disposed && identical(project, owner) && _opening == opening;
    if (!current()) {
      throw CoreFailure(
        'refactor.owner',
        'The captured workspace is no longer open',
      );
    }
    final generations = {
      for (final b in owner.store.buffers.values) b.id: b.generation,
    };
    try {
      return await prepare((_) {
        if (!current()) return;
        cached.clear();
        schedule();
        notifyListeners();
      });
    } finally {
      if (current() &&
          owner.store.buffers.values.any(
            (b) => generations[b.id] != b.generation,
          )) {
        cached.clear();
        schedule(immediate: true);
        notifyListeners();
      }
    }
  }

  Future<bool> recoverFileOperation(
    Map<String, dynamic> record, {
    bool publication = false,
  }) async {
    final owner = project, navigation = _opening;
    bool current() =>
        !disposed && identical(project, owner) && navigation == _opening;
    if (owner == null || !await flush() || !current()) return false;
    if (publication) {
      await publications.recoverFileMoves(owner, record);
    } else {
      await recovery.adoptFileMoves(record, owner.recoveryOwner);
    }
    if (!current()) return false;
    final entries = record[publication ? 'outcomes' : 'buffers'] as List;
    _followSemanticTransitions([
      for (final value in entries)
        if (Uri.file(value['sourcePath'] as String).toString() != value['id'])
          SemanticTransition(
            Uri.file(value['sourcePath'] as String).toString(),
            '',
            '',
            destinationResource: value['id'] as String,
          ),
    ]);
    final formRecord = record['form'], draftRecord = record['draft'];
    final destination = formRecord is Map
        ? formRecord['target']['buffer']
        : draftRecord is Map
        ? draftRecord['buffer']
        : entries.first['id'];
    await openFile(destination as String);
    if (!current()) return false;
    if (draftRecord is Map) {
      draft = PropertySession.restore(Map<String, dynamic>.from(draftRecord));
    }
    if (formRecord is Map) {
      form = FormSession.restore(Map<String, dynamic>.from(formRecord));
    }
    mode = 'Source';
    schedule(immediate: true);
    notifyListeners();
    return true;
  }

  void _followSemanticTransitions(List<SemanticTransition> transitions) {
    if (transitions.isEmpty) return;
    for (final t in transitions) {
      if (t.from.isEmpty && t.to.isEmpty && t.mode != 'relocation') {
        _followFilePresence(t);
        continue;
      }
      final fileMove =
          t.from.isEmpty && t.to.isEmpty && t.resource != t.toResource;
      final folds = <SourceLocation, List<String>>{};
      for (final entry in sourceFoldViews.entries) {
        if (entry.value.isEmpty) {
          folds.putIfAbsent(entry.key.follow(t), () => []);
        }
        for (final pointer in entry.value) {
          final source = entry.key.at(pointer);
          if (t.mode != 'relocation' && source.affectedBy(t)) continue;
          final next = source.follow(t);
          final values = folds.putIfAbsent(next.at(''), () => []);
          if (!values.contains(next.pointer)) values.add(next.pointer);
        }
      }
      sourceFoldViews
        ..clear()
        ..addAll(folds);
      _referenceNavigation = _referenceNavigation?.follow(t);
      final references = {
        for (final e in referenceViews.entries)
          (fileMove && e.key == t.resource ? t.toResource : e.key): (
            query: e.value.query,
            scroll: e.value.scroll,
            detail: e.value.detail?.follow(t),
            trail: e.value.trail.map((target) => target.follow(t)).toList(),
          ),
      };
      referenceViews
        ..clear()
        ..addAll(references);
      final objects = {
        for (final e in referenceObjects.entries)
          if (t.mode == 'relocation' || !e.key.location.affectedBy(t))
            (location: e.key.location.follow(t), data: e.key.data): e.value,
      };
      referenceObjects
        ..clear()
        ..addAll(objects);
      final texts = {
        for (final e in referenceText.entries)
          if (t.mode == 'relocation' || !e.key.location.affectedBy(t))
            (location: e.key.location.follow(t), format: e.key.format): e.value,
      };
      referenceText
        ..clear()
        ..addAll(texts);
      final target = _designNavigation;
      if (t.mode == 'relocation' && target != null) {
        _designNavigation = (
          owner: target.owner,
          location: target.location.follow(t),
          kind: target.kind,
        );
      }
      final selected = selectedLocation, next = selected.follow(t);
      selectedLocation = next;
      if (selected.resource == t.resource &&
          t.affects(selected.pointer) &&
          active == t.resource &&
          t.toResource != t.resource) {
        active = t.toResource;
        if (!tabs.contains(active)) tabs.add(active!);
      }
      final roots = {
        for (final e in viewStates.entries)
          (fileMove && e.key == t.resource ? t.toResource : e.key): (
            location: e.value.location.follow(t),
            mode: e.value.mode,
            preview: e.value.preview,
            active:
                e.value.active == t.resource &&
                    (fileMove ||
                        e.value.location.resource == t.resource &&
                            t.affects(e.value.location.pointer))
                ? t.toResource
                : e.value.active,
          ),
      };
      viewStates
        ..clear()
        ..addAll(roots);
      for (var i = 0; i < history.length; i++) {
        final old = history[i];
        history[i] = (
          location: old.location.follow(t),
          mode: old.mode,
          active:
              old.active == t.resource &&
                  (fileMove ||
                      old.location.resource == t.resource &&
                          t.affects(old.location.pointer))
              ? t.toResource
              : old.active,
        );
      }
      _followSchemaTrees(t);
      if (t.mode == 'relocation') {
        final pages = {
          for (final e in objectPages.entries) e.key.follow(t): e.value,
        };
        objectPages
          ..clear()
          ..addAll(pages);
      }
      if (fileMove) {
        final moved = tabs
            .map((id) => id == t.resource ? t.toResource : id)
            .toSet();
        tabs
          ..clear()
          ..addAll(moved);
        if (active == t.resource) active = t.toResource;
        if (root == t.resource) root = t.toResource;
        _context++;
        analysis = null;
        lastGood = null;
        cached.clear();
      }
    }
    _semanticViewRevision++;
  }

  void _followSchemaTrees(SemanticTransition t) {
    final mapped = <SourceLocation, SchemaTreeView>{};
    final transfers = <SourceLocation, SchemaTreeView>{};
    SourceLocation destination(SourceLocation location) {
      SourceLocation? owner;
      final fileMove = t.from.isEmpty && t.to.isEmpty;
      for (final candidate in schemaTrees.keys) {
        final next = fileMove ? candidate.follow(t) : candidate;
        if (next.root == location.root &&
            next.resource == location.resource &&
            (location.pointer == next.pointer ||
                location.pointer.startsWith('${next.pointer}/')) &&
            (owner == null || next.pointer.length > owner.pointer.length)) {
          owner = next;
        }
      }
      return owner ?? location;
    }

    for (final entry in schemaTrees.entries) {
      final source = entry.key, next = source.follow(t), state = entry.value;
      if (t.mode != 'relocation' && source.affectedBy(t)) continue;
      String? inTree(String pointer) {
        final child = source.at(pointer).follow(t);
        return child.resource == next.resource &&
                (child.pointer == next.pointer ||
                    child.pointer.startsWith('${next.pointer}/')) &&
                (t.mode == 'relocation' || child.pointer == pointer)
            ? child.pointer
            : null;
      }

      if (source.resource == t.resource &&
          t.mode == 'relocation' &&
          !(t.toResource == next.resource &&
              (t.to == next.pointer || t.to.startsWith('${next.pointer}/')))) {
        final expansion = {
          for (final pointer in state.expanded)
            if (t.affects(pointer)) t.map(pointer),
        };
        final counts = {
          for (final e in state.counts.entries)
            if (t.affects(e.key)) t.map(e.key): e.value,
        };
        if (expansion.isNotEmpty || counts.isNotEmpty) {
          final target = destination(
            SourceLocation(next.root, t.toResource, t.to),
          );
          final previous = transfers[target];
          transfers[target] = (
            expanded: {t.to, ...?previous?.expanded, ...expansion},
            counts: {...?previous?.counts, ...counts},
            scroll: 0,
            selection: state.selection != null && t.affects(state.selection!)
                ? t.map(state.selection!)
                : t.to,
          );
        }
      }
      final value = (
        expanded: {for (final pointer in state.expanded) ?inTree(pointer)},
        counts: {for (final e in state.counts.entries) ?inTree(e.key): e.value},
        scroll: state.scroll,
        selection: state.selection == null
            ? null
            : source.at(state.selection!).follow(t).resource == next.resource
            ? source.at(state.selection!).follow(t).pointer
            : next.pointer,
      );
      if (t.mode == 'relocation' &&
          source.resource == t.resource &&
          t.affects(source.pointer)) {
        transfers[destination(next)] = value;
      } else {
        mapped[next] = value;
      }
    }
    for (final e in transfers.entries) {
      final previous = mapped.remove(e.key), incoming = e.value;
      mapped[e.key] = (
        expanded: {...?previous?.expanded, ...incoming.expanded},
        counts: {...?previous?.counts, ...incoming.counts},
        scroll: previous?.scroll ?? incoming.scroll,
        selection: incoming.selection ?? previous?.selection,
      );
    }
    while (mapped.length > 64) {
      mapped.remove(mapped.keys.first);
    }
    schemaTrees
      ..clear()
      ..addAll(mapped);
  }

  void _followFilePresence(SemanticTransition transition) {
    final id = transition.toResource;
    if (id != transition.resource) {
      _followSemanticTransitions([
        SemanticTransition(
          transition.resource,
          '',
          '',
          destinationResource: id,
        ),
      ]);
    }
    if (transition.mode == 'removal') {
      final at = tabs.indexOf(id),
          wasActive = active == id,
          selected = selectedResource == id,
          location = selectedLocation;
      tabs.removeWhere((resource) => resource == id);
      if (wasActive) {
        ++_selection;
        active = root != id && store?.buffers.containsKey(root) == true
            ? root
            : tabs
                  .where(
                    (resource) => store?.buffers.containsKey(resource) == true,
                  )
                  .firstOrNull;
      }
      if (selected) {
        selectedResource = root;
        selectedPointer = '/info';
        selectedOccurrence = null;
      }
      filePresenceViews[id] = (
        location: location,
        tab: at,
        active: wasActive,
        selected: selected,
        navigation: _selection,
        fallback: active,
      );
      while (filePresenceViews.length > 128) {
        filePresenceViews.remove(filePresenceViews.keys.first);
      }
    } else {
      final remembered = filePresenceViews.remove(id);
      if (remembered != null && store?.buffers.containsKey(id) == true) {
        if (remembered.tab >= 0 && !tabs.contains(id)) {
          tabs.insert(remembered.tab.clamp(0, tabs.length), id);
        }
        if (remembered.location.root == root &&
            remembered.navigation == _selection &&
            remembered.fallback == active) {
          if (remembered.active) {
            ++_selection;
            active = id;
          }
          if (remembered.selected) selectedLocation = remembered.location;
        }
      }
    }
    _context++;
    analysis = null;
    // Keep an independently chosen Reference reading position, explicitly
    // outdated until feedback for the accepted revision arrives.
    cached.clear();
  }

  /// Capture a dialog's source after its preceding inline edit is durable.
  /// The current lease already supplies fields when no accepted edit changed it.
  Future<Map<String, dynamic>?> prepareObjectAction(
    Map<String, dynamic> item, {
    Map<String, dynamic> Function(Map<String, dynamic>)? fromProjection,
  }) async {
    final owner = project,
        selectedRoot = root,
        navigation = _opening,
        selection = _selection,
        target = selectedLocation;
    final buffer = store?.buffers[item['resource']];
    bool current() =>
        !disposed &&
        identical(project, owner) &&
        root == selectedRoot &&
        navigation == _opening &&
        selection == _selection &&
        target == selectedLocation &&
        identical(store?.buffers[item['resource']], buffer);
    bool rebound() =>
        draft?.buffer == item['resource'] &&
        draft?.pointer == item['pointer'] &&
        draft?.generation == buffer?.generation;
    if (owner == null || selectedRoot == null || buffer == null || !current()) {
      return null;
    }
    if (buffer.generation != item['generation'] && !rebound()) {
      throw CoreFailure('draft.stale', 'The captured source target changed');
    }
    final before = buffer.generation;
    final input = draft, inputRevision = draft?.inputRevision;
    final pendingInput =
        input != null &&
        input.pending &&
        input.root == selectedRoot &&
        input.buffer == buffer.id &&
        input.generation == before;
    // A projected launcher may follow another field's accepted flush. The
    // actual shared input and revision prove that commit; an unrelated edit
    // or later input cannot borrow its new generation.
    bool acceptedInput() =>
        pendingInput &&
        draft != null &&
        identical(draft!.values, input.values) &&
        draft!.inputRevision == inputRevision &&
        draft!.generation == buffer.generation &&
        !draft!.pending;
    if (!await flush() || !current()) return null;
    if (buffer.generation != before &&
        !(fromProjection == null ? rebound() : acceptedInput())) {
      throw CoreFailure(
        'draft.stale',
        'Source changed outside the accepted fields',
      );
    }
    final authority = item['authoringContext'];
    if (buffer.generation == item['generation'] &&
        authority is Map<String, dynamic> &&
        owner.authoringContext(selectedRoot, authority) != null) {
      return item;
    }
    final generation = buffer.generation;
    // Specialized forms need the captured operation projection, including its
    // exact example text. Keep this preparation local: semantic feedback and
    // its independently running check remain owned by analyse().
    final Map<String, dynamic> result;
    try {
      result = fromProjection == null
          ? await owner.inspectObject(
              selectedRoot,
              buffer.id,
              item['pointer'] as String,
              offset: item['offset'] as int? ?? 0,
              contextKind: item['kind'] as String?,
            )
          : await owner.check(
              selectedRoot,
              schemaEvaluation: false,
              cancelled: () => !current(),
            );
    } on CoreFailure {
      if (!current()) return null;
      rethrow;
    }
    if (!current()) return null;
    if (buffer.generation != generation) {
      throw CoreFailure(
        'draft.stale',
        'Source changed while acquiring its fields',
      );
    }
    final fresh = fromProjection == null
        ? result
        : <String, dynamic>{
            ...fromProjection(result),
            'authoringContext': result['authoringContext'],
          };
    if (fresh['resource'] != buffer.id ||
        fresh['pointer'] != item['pointer'] ||
        fresh['generation'] != generation) {
      throw CoreFailure('draft.stale', 'The prepared source target changed');
    }
    return fresh;
  }

  PropertySession bind(Map<String, dynamic> item, {bool reviewedCopy = false}) {
    if (item['shared'] == true &&
        !(reviewedCopy && scopeSafe(item, reviewedCopy: true))) {
      throw CoreFailure(
        'draft.shared',
        'This operation belongs to a referenced Path Item. Edit its shared definition explicitly in Source.',
      );
    }
    final b = store!.get(item['resource']);
    if (draft != null &&
        draft!.pointer == item['pointer'] &&
        draft!.buffer == b.id &&
        (draft!.pending || draft!.generation == b.generation)) {
      return draft!;
    }
    if (item['root'] != null && item['root'] != root) {
      throw CoreFailure(
        'draft.root',
        'This form belongs to another contract root',
      );
    }
    if (item['generation'] != null && item['generation'] != b.generation) {
      throw CoreFailure(
        'draft.stale',
        'This form belongs to an older source generation; the captured occurrence must be reviewed',
      );
    }
    final range = List<int>.from(item['range']);
    draft = PropertySession(
      root: root ?? b.id,
      buffer: b.id,
      generation: b.generation,
      pointer: item['pointer'],
      range: range,
      expected: b.text.substring(range[0], range[1]),
    );
    return draft!;
  }

  Future<bool>? _flushing;
  Future<bool> flush() => _flushPending();

  Future<bool> _flushPending({bool acceptedSave = false}) async {
    if (_disposed || (_shuttingDown && !acceptedSave)) return false;
    if (form != null || formApplying) {
      error = 'Apply or explicitly discard the captured dialog before leaving its source target.';
      notifyListeners();
      return false;
    }
    final applying = _flushing;
    if (applying != null) {
      final completed = await applying;
      if (identical(_flushing, applying)) _flushing = null;
      if (draft?.pending ?? false) {
        return _flushPending(acceptedSave: acceptedSave);
      }
      return completed;
    }
    _flushing = _flush();
    try {
      return await _flushing!;
    } finally {
      _flushing = null;
    }
  }

  Future<bool> _flush() async {
    final captured = project, selectedRoot = root, opening = _opening;
    bool current() =>
        !_disposed &&
        identical(project, captured) &&
        root == selectedRoot &&
        opening == _opening;
    final pending = draft;
    if (pending == null || !pending.pending) {
      // Mounted fields still share this input owner. A committed field's blur
      // can flush immediately before its neighbour receives input; clearing
      // the clean binding here would orphan that neighbour's callbacks.
      // Navigation/model reconciliation replaces it at the normal boundary.
      return true;
    }
    final accepted = Map<String, Object?>.from(pending.values);
    final PropertySession? rebound;
    try {
      rebound = await captured!.proposeAndApply(
        selectedRoot!,
        pending,
        pending.actions(),
        acceptedValues: accepted,
        current: current,
      );
    } on Object catch (failure) {
      if (!current()) return false;
      pending.errors['session'] = failure.toString();
      error = failure.toString();
      notifyListeners();
      return false;
    }
    if (!current()) return false;
    _invalidateResource(pending.buffer);
    draft = rebound;
    error = rebound?.pending == true
        ? 'New input arrived while fields were applying. Finish the current draft before continuing.'
        : null;
    schedule(immediate: true);
    // The edit is accepted. A checkpoint failure is a storage failure, not a
    // rejected proposal or an error attached to the old source occurrence.
    try {
      await persist();
    } on Object {
      return false;
    }
    return current() && rebound?.pending != true;
  }

  Future<void> mutate(
    Map<String, dynamic> item,
    List<Map<String, Object?>> actions, {
    String? authoredField,
  }) async {
    final capturedProject = project;
    final capturedRoot = root, opening = _opening;
    bool current() =>
        !disposed &&
        capturedProject != null &&
        identical(project, capturedProject) &&
        root == capturedRoot &&
        opening == _opening;
    if (!current()) {
      throw CoreFailure('draft.owner', 'Workspace is no longer active');
    }
    if (form != null && !formApplying) {
      throw CoreFailure('draft.pending', 'Resolve the captured form first');
    }
    final resource = item['resource'], pointer = item['pointer'];
    final buffer = store?.buffers[resource],
        pending = draft ?? (formApplying ? _applyingForm?.target : null);
    if (buffer == null || item['generation'] != buffer.generation) {
      throw CoreFailure(
        'draft.stale',
        'The captured source generation changed',
      );
    }
    final sameTarget =
        pending != null &&
        pending.root == capturedRoot &&
        pending.buffer == resource &&
        pending.pointer == pointer &&
        pending.generation == buffer.generation;
    // Fields on this occurrence and the local action are one accepted command.
    // A different captured owner must still finish its own durable boundary.
    if (!sameTarget && !await (formApplying ? _flush() : flush())) {
      throw CoreFailure('draft.pending', 'Resolve pending fields first');
    }
    if (!current() ||
        !identical(store?.buffers[resource], buffer) ||
        item['generation'] != buffer.generation) {
      throw CoreFailure('draft.stale', 'The captured source owner changed');
    }
    final authority = item['authoringContext'] as Map<String, dynamic>?;
    final feedback = authority == null
        ? null
        : capturedProject!.authoringContext(capturedRoot!, authority);
    if (feedback == null ||
        item['snapshot'] != null &&
            item['snapshot'] != authority!['snapshot']) {
      throw CoreFailure(
        'draft.stale',
        'The captured authoring context changed',
      );
    }
    final fieldPointer = authoredField == null
        ? null
        : '$pointer/${authoredField.replaceAll('~', '~0').replaceAll('/', '~1')}';
    final singleField =
        authoredField == null ||
        actions.length == 1 &&
            const [
              'set',
              'setData',
              'remove',
            ].contains(actions.single['kind']) &&
            actions.single['pointer'] == fieldPointer;
    if (!singleField ||
        !scopeSafe(item, authoredField: authoredField, feedback: feedback)) {
      throw CoreFailure(
        'draft.scope',
        'This source scope is unavailable or changed; retain the draft and review its source',
      );
    }
    final session = sameTarget ? pending : bind(item);
    final accepted = Map<String, Object?>.from(session.values);
    final rebound = await capturedProject!.proposeAndApply(
      capturedRoot!,
      session,
      [...session.actions(), ...actions],
      acceptedValues: accepted,
      current: () =>
          current() &&
          capturedProject.authoringContext(capturedRoot, authority!) != null,
    );
    if (!current()) {
      throw CoreFailure('draft.owner', 'Workspace changed while applying');
    }
    draft = rebound;
    if (identical(form, _applyingForm)) form = null;
    error = null;
    _invalidateResource(session.buffer);
    schedule(immediate: true);
    try {
      await persist();
    } on Object {
      throw CoreFailure(
        'draft.applied.recovery',
        'The source edit was accepted, but its recovery checkpoint failed',
      );
    }
  }

  void _invalidateResource(String id) {
    for (final entry
        in project?.dependencies.entries ?? <MapEntry<String, Set<String>>>[]) {
      if (entry.value.contains(id)) cached.remove(entry.key);
    }
  }

  void sourceDelta(TextEdit edit) {
    if (disposed) return;
    store!.apply([edit], label: 'Source');
    _invalidateResource(edit.buffer);
    checkpoint();
    schedule(notify: false);
    _notifySource();
  }

  void sourceEdit(String id, String text) {
    if (disposed) return;
    store!.replace(id, text);
    _invalidateResource(id);
    checkpoint();
    schedule(notify: false);
    _notifySource();
  }

  bool _sourceNotification = false;
  bool get sourceNotification => _sourceNotification;

  void _notifySource() {
    final previous = _sourceNotification;
    _sourceNotification = true;
    try {
      notifyListeners();
    } finally {
      _sourceNotification = previous;
    }
  }

  Future<void>? _persistingRecovery;
  Future<void> persist({bool all = false}) {
    // Apply owns the final source checkpoint after releasing its draft owner.
    // Explicit workspace boundaries still persist every captured input.
    if (!all && _applyingForm != null) return Future<void>.value();
    final previous = _persistingRecovery;
    final writing = _persist(all: all);
    // A boundary with no new changes must still wait for checkpoints already
    // captured by typing. Their writer retains coalescing and durability.
    final completion = previous == null
        ? writing
        : Future.wait<void>([previous, writing]).then<void>((_) {});
    _persistingRecovery = completion;
    return completion.whenComplete(() {
      if (identical(_persistingRecovery, completion)) {
        _persistingRecovery = null;
      }
    });
  }

  Future<void> _persist({required bool all}) async {
    final captured = project;
    if (captured == null) return;
    final capturedForm = form;
    final selected = all
        ? captured.store.fileBuffers.toSet()
        : _pendingRecovery.where(captured.store.ownsFileBuffer).toSet();
    _pendingRecovery.removeAll(selected);
    final fieldVersions = <String, Object>{
      for (final id in {
        draft?.buffer,
        capturedForm?.target.buffer,
      }.whereType<String>())
        id: (
          draft?.buffer == id ? draft : null,
          draft?.buffer == id ? draft?.inputRevision : null,
          capturedForm?.target.buffer == id ? capturedForm : null,
          capturedForm?.target.buffer == id
              ? capturedForm?.inputRevision
              : null,
          capturedForm?.target.buffer == id
              ? capturedForm?.target.inputRevision
              : null,
        ),
    };
    for (final id in {..._recoveryFieldVersions.keys, ...fieldVersions.keys}) {
      if (_recoveryFieldVersions[id] == fieldVersions[id]) continue;
      final buffer = captured.store.buffers[id];
      if (buffer != null) selected.add(buffer);
    }
    _recoveryFieldVersions
      ..clear()
      ..addAll(fieldVersions);
    try {
      if (all || selected.isNotEmpty) {
        await recovery.persistFileMoves(
          captured.recoveryOwner,
          draft: draft?.pending == true ? draft : null,
          form: capturedForm,
          affected: all ? null : selected,
        );
      }
      await Future.wait(
        selected
            .where(
              (b) =>
                  !b.hasFileIntent &&
                  !b.pendingFilePublication &&
                  !captured.store.hasPublicationGroup(b),
            )
            .map(
              (b) => recovery.persist(
                b,
                draft: draft?.buffer == b.id && draft!.pending ? draft : null,
                form: capturedForm?.target.buffer == b.id ? capturedForm : null,
              ),
            ),
      );
      if (identical(project, captured)) storageError = null;
    } on Object catch (e) {
      if (identical(project, captured)) {
        _pendingRecovery.addAll(selected);
        storageError = e.toString();
      }
      if (!_disposed) notifyListeners();
      rethrow;
    }
  }

  void checkpoint() {
    unawaited(
      persist(all: false).catchError((Object e) {
        if (!_disposed) {
          error = e.toString();
          notifyListeners();
        }
      }),
    );
  }

  FormSession beginForm(
    String kind,
    Map<String, dynamic> item,
    Map<String, Object?> arguments,
    Map<String, dynamic> initial,
  ) {
    if (_disposed || form != null || formApplying) {
      throw CoreFailure(
        'draft.pending',
        'Another captured form needs resolution',
      );
    }
    final target = bind(
      item,
      reviewedCopy: const [
        'object.extract',
        'object.extractFile',
        'object.moveDefinition',
        'object.rename',
        'object.renameProperty',
        'object.renameResponse',
        'object.renameSchemaDefinition',
      ].contains(kind),
    );
    final b = store!.get(target.buffer);
    draft = null;
    final session = FormSession(
      kind: kind,
      target: target,
      contentIdentity: textIdentity(b.text),
      arguments: arguments,
      initial: Map<String, Object?>.from(initial),
    );
    final recovered = restoringForm;
    if (recovered != null) {
      recovered.verify(b, root!, restoring: true);
      if (recovered.kind != kind ||
          recovered.target.pointer != target.pointer ||
          jsonEncode(recovered.arguments) != jsonEncode(arguments)) {
        throw CoreFailure(
          'draft.target',
          'Recovered dialog ownership does not match',
        );
      }
      session.values
        ..clear()
        ..addAll(recovered.values);
      restoringForm = null;
    }
    form = session;
    notifyListeners();
    return session;
  }

  Future<void> applyForm(
    FormSession owner,
    Future<void> Function() apply,
  ) async {
    if (!ownsForm(owner) || formApplying) {
      throw CoreFailure(
        'draft.owner',
        'This dialog is no longer the active captured form',
      );
    }
    owner.verify(store!.get(owner.target.buffer), root!);
    _applyingForm = owner;
    Object? failure;
    StackTrace? stack;
    try {
      await apply();
    } on Object catch (error, trace) {
      failure = error;
      stack = trace;
    } finally {
      _applyingForm = null;
    }
    // A mutation consumes its form at acceptance. Later failures cannot turn
    // that accepted source back into an editable draft on the previous capture.
    if (failure == null || !identical(form, owner)) {
      if (identical(form, owner)) form = null;
      try {
        await persist();
      } on Object {
        throw CoreFailure(
          'draft.applied.recovery',
          'The source edit was accepted, but its recovery checkpoint failed',
        );
      }
    } else {
      checkpoint();
    }
    if (failure != null) Error.throwWithStackTrace(failure, stack!);
  }

  Future<void> cancelForm(FormSession owner) async {
    if (_disposed || formApplying) return;
    if (identical(form, owner)) {
      form = null;
      if (owner.target.pending) draft = owner.target;
      await persist();
      if (!_disposed) notifyListeners();
    }
  }

  bool ownsForm(FormSession owner) =>
      !_disposed && identical(form, owner) && root == owner.target.root;

  void setMode(String value) {
    if (disposed) return;
    mode = value;
    notifyListeners();
  }

  Future<void> discardDrafts() async {
    if (disposed) return;
    final owner = project, navigation = _opening;
    if (formApplying) {
      throw CoreFailure('draft.applying', 'Wait for the current transaction');
    }
    draft?.discard();
    draft = null;
    form = null;
    restoringForm = null;
    await persist();
    if (!disposed && identical(project, owner) && navigation == _opening) {
      notifyListeners();
    }
  }

  Future<void> resumePropertyDraft() async {
    final captured = draft, owner = project, navigation = _opening;
    if (captured == null || owner == null) return;
    bool current() =>
        !disposed &&
        identical(project, owner) &&
        navigation == _opening &&
        identical(draft, captured);
    final rebound = await owner.recoverPropertyDraft(captured);
    if (!current()) return;
    // The input owner is shared; edits arriving during inspection are retained.
    root = captured.root;
    selectedResource = captured.buffer;
    selectedPointer = captured.pointer;
    selectedOccurrence = null;
    mode = 'Design';
    _activateFile(captured.buffer, retainedDraft: rebound);
    await persist();
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    schedule(immediate: true);
    notifyListeners();
  }

  Future<void> recoverBufferDraft(Map<String, dynamic> record) async {
    final owner = project;
    if (owner == null) {
      throw CoreFailure('recovery.owner', 'Open the recovery project first');
    }
    if (hasPendingFields) {
      throw CoreFailure(
        'draft.pending',
        'Apply or discard current captured fields before adopting recovery',
      );
    }
    final navigation = _opening;
    var expectedDraft = draft;
    var expectedForm = form;
    var expectedInput = _fieldInputIdentity();
    bool currentInput() =>
        !disposed &&
        identical(project, owner) &&
        navigation == _opening &&
        identical(draft, expectedDraft) &&
        identical(form, expectedForm) &&
        expectedInput == _fieldInputIdentity();
    final id = record['id'] as String;
    final existing = owner.store.buffers[id];
    // Newly decoded buffers start at generation 1. Acquisition also yields
    // after registration, so edits to a newly loaded buffer must be detected.
    final generation = existing?.generation ?? 1;
    final buffer = await owner.buffer(id, recovery: record);
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    if (!currentInput() ||
        (existing != null && !identical(existing, buffer)) ||
        buffer.generation != generation) {
      throw CoreFailure(
        'recovery.stale',
        'Input changed while recovery was loading. New input and the recovery record are preserved; retry after reviewing them.',
      );
    }
    final recoveredDraft = record['draft'] is Map
        ? PropertySession.restore(
            Map<String, dynamic>.from(record['draft'] as Map),
          )
        : null;
    final recoveredForm = record['form'] is Map
        ? FormSession.restore(Map<String, dynamic>.from(record['form'] as Map))
        : null;
    var acceptedGeneration = buffer.generation;
    await recovery.adopt(
      record,
      buffer,
      store: owner.store,
      draft: recoveredDraft,
      form: recoveredForm,
      current: () =>
          currentInput() &&
          owner.store.ownsFileBuffer(buffer) &&
          buffer.generation == acceptedGeneration,
      onAdopted: () {
        // Source and fields are adopted together, after all asynchronous checks.
        // Keep them in the controller even if durable persistence then fails.
        draft = expectedDraft = recoveredDraft;
        form = expectedForm = recoveredForm;
        expectedInput = _fieldInputIdentity();
        acceptedGeneration = buffer.generation;
        owner.store.retireHistory({buffer.id});
        mode = 'Source';
        _activateFile(buffer.id, retainedDraft: recoveredDraft);
      },
    );
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    schedule(immediate: true);
    notifyListeners();
  }

  Object _fieldInputIdentity() => (
    draft,
    draft?.inputRevision,
    draft?.composing,
    form,
    form?.inputRevision,
    form?.target.inputRevision,
    form?.target.composing,
    form?.composing.join(','),
    _applyingForm,
    _applyingForm?.inputRevision,
    formApplying,
  );

  void schedule({bool immediate = false, bool notify = true}) {
    if (disposed) return;
    _debounce?.cancel();
    _context++;
    analysis = null;
    unawaited(engine.cancelPrefix('ui-'));
    checking = true;
    checkingSemantics = false;
    if (notify) notifyListeners();
    if (immediate) {
      final revision = _context;
      scheduleMicrotask(() {
        if (!disposed && revision == _context) unawaited(analyse());
      });
    } else {
      _debounce = Timer(const Duration(milliseconds: 300), () => analyse());
    }
  }

  Future<PolicyCodeReview> reviewGovernanceCode({
    required String requestId,
    required bool Function() cancelled,
  }) async {
    final owner = project, selected = root, navigation = navigationGeneration;
    bool current() =>
        !disposed &&
        identical(owner, project) &&
        root == selected &&
        navigationGeneration == navigation &&
        !cancelled();
    if (owner == null || selected == null || !await flush() || !current()) {
      throw CoreFailure(
        'cancelled',
        'Code review no longer owns this project scope',
      );
    }
    final review = await owner.reviewPolicyCode(
      selected,
      requestId: requestId,
      cancelled: () => !current(),
      onResourceRefreshed: (_) {
        if (current()) notifyListeners();
      },
    );
    if (!current()) {
      throw CoreFailure(
        'cancelled',
        'Code review no longer owns this project scope',
      );
    }
    return review;
  }

  Future<void> runGovernance({PolicyCodeApproval? codeApproval}) async {
    final owner = project, selected = root, navigation = navigationGeneration;
    if (owner == null ||
        selected == null ||
        !await flush() ||
        disposed ||
        !identical(project, owner) ||
        root != selected ||
        navigationGeneration != navigation) {
      return;
    }
    _debounce?.cancel();
    _context++;
    await engine.cancelPrefix('ui-');
    if (disposed ||
        !identical(project, owner) ||
        root != selected ||
        navigationGeneration != navigation) {
      return;
    }
    await analyse(governance: true, codeApproval: codeApproval);
  }

  Future<void> analyse({
    bool governance = false,
    PolicyCodeApproval? codeApproval,
  }) async {
    if (disposed) return;
    _debounce?.cancel();
    final project = this.project, id = root ?? active, context = ++_context;
    if (project == null || id == null) {
      final wasChecking = checking || checkingSemantics;
      checking = false;
      checkingSemantics = false;
      if (wasChecking) notifyListeners();
      return;
    }
    if (governance) _governanceContext = context;
    final alreadyChecking = checking;
    checking = true;
    checkingSemantics = false;
    if (!alreadyChecking) notifyListeners();
    bool current() =>
        !disposed &&
        context == _context &&
        (root ?? active) == id &&
        identical(this.project, project);
    void adopt(Map<String, dynamic> result) {
      if (!current()) return;
      for (final resource in result['resources'] as List? ?? []) {
        final uri = Uri.parse(resource['id']);
        if (uri.scheme == 'file' && !project.files.contains(uri.toFilePath())) {
          project.files.add(uri.toFilePath());
        }
      }
      project.files.sort();
      final source = result['projection'] as Map<String, dynamic>? ?? result;
      final authority = result['authoringContext'];
      final previous = analysis?['projection'] as Map<String, dynamic>?;
      // Progress and final feedback share one immutable source capture. Bind
      // its native models once; semantic results still replace analysis below.
      final projection =
          authority != null &&
              previous != null &&
              identical(analysis?['authoringContext'], authority)
          ? previous
          : <String, dynamic>{
              ...source,
              if (source['info'] is Map)
                'info': <String, dynamic>{
                  ...source['info'] as Map,
                  'authoringContext': authority,
                },
              for (final name in const [
                'operations',
                'components',
                'pathItems',
                'otherRootObjects',
              ])
                if (source[name] is List)
                  name: <Map<String, dynamic>>[
                    for (final value in source[name] as List)
                      <String, dynamic>{
                        ...value as Map,
                        'authoringContext': authority,
                      },
                  ],
            };
      analysis = {
        ...result,
        for (final name in const [
          'info',
          'operations',
          'components',
          'pathItems',
          'otherRootObjects',
        ])
          if (projection.containsKey(name)) name: projection[name],
        'projection': projection,
      };
      if (!(projection['status'] == 'incomplete' &&
              lastGood != null &&
              (projection['operations'] as List).length <
                  (lastGood!['operations'] as List).length) &&
          projection['info'] != null &&
          !(projection['findings'] as List).any(
            (finding) =>
                finding['category'] == 'syntax' ||
                finding['code'] == 'structure.type' ||
                finding['code'] == 'parameter.container.type',
          )) {
        lastGood = projection;
        cached[id] = projection;
        while (cached.length > 16) {
          cached.remove(cached.keys.first);
        }
      }
      error = null;
    }

    try {
      void refreshed(String _) {
        if (current()) notifyListeners();
      }

      void progress(Map<String, dynamic> result) {
        if (!current()) return;
        adopt(result);
        checking = false;
        checkingSemantics = true;
        notifyListeners();
      }

      final result = governance
          ? await project.lint(
              id,
              requestId: 'ui-$context',
              cancelled: () => !current(),
              onResourceRefreshed: refreshed,
              onProgress: progress,
              codeApproval: codeApproval,
            )
          : await project.check(
              id,
              requestId: 'ui-$context',
              cancelled: () => !current(),
              onResourceRefreshed: refreshed,
              onProgress: progress,
            );
      if (_disposed ||
          context != _context ||
          (root ?? active) != id ||
          !identical(this.project, project)) {
        return;
      }
      adopt(result);
    } on Object catch (e) {
      if (!_disposed &&
          context == _context &&
          identical(this.project, project)) {
        error = e.toString();
        analysis = null;
      }
    } finally {
      if (context == _context && !_disposed) {
        checking = false;
        checkingSemantics = false;
        notifyListeners();
      }
    }
  }

  Future<void> saveAll() => saveBuffers();
  Future<void>? _saving;
  int _queuedSaves = 0;
  Future<void> saveBuffers({Set<String>? only}) async {
    if (disposed || project == null) {
      throw CoreFailure('save.owner', 'No active workspace can be saved');
    }
    if (_queuedSaves >= 32) {
      throw CoreFailure(
        'save.queue',
        'Wait for the pending saves before saving again',
      );
    }
    final owner = project!, navigation = _opening;
    final selected = only == null ? null : Set<String>.unmodifiable(only);
    final previous = _saving;
    Future<void> run() async {
      if (previous != null) {
        try {
          await previous;
        } on Object {
          // That request reports its own failure. This separately selected save
          // must still evaluate its own current buffers and publication outcome.
        }
      }
      if (_disposed || !identical(project, owner) || navigation != _opening) {
        throw CoreFailure(
          'save.owner',
          'Workspace changed before this save could start',
        );
      }
      await _saveBuffers(only: selected);
    }

    _queuedSaves++;
    final next = run();
    _saving = next;
    try {
      await next;
    } finally {
      _queuedSaves--;
      if (identical(_saving, next)) _saving = null;
    }
  }

  Future<void> _saveBuffers({Set<String>? only}) async {
    final owner = project, navigation = _opening;
    // Only saveBuffers can enter this method, after accepting and freezing its
    // workspace/selection. Shutdown rejects new saves but drains these owners.
    if (!await _flushPending(acceptedSave: true)) {
      throw CoreFailure(
        'draft.pending',
        'Pending fields must be corrected or discarded',
      );
    }
    final captured = project;
    if (_disposed ||
        captured == null ||
        !identical(owner, captured) ||
        navigation != _opening) {
      throw CoreFailure(
        'save.owner',
        'Workspace changed while preparing this save',
      );
    }
    final chosen = captured
        .publicationBuffersFor(
          captured.store.fileBuffers.where(
            (b) =>
                (b.present || b.dirty) && (only == null || only.contains(b.id)),
          ),
        )
        .toList();
    final generations = {for (final b in chosen) b.id: b.generation};
    final result = await publications.save(captured, chosen);
    // Publication changes baselines rather than source revisions. These exact
    // owners still need their recovery records retired or updated.
    _pendingRecovery.addAll(chosen);
    if (!disposed &&
        identical(project, captured) &&
        chosen.any((b) => b.generation != generations[b.id])) {
      for (final b in chosen) {
        _invalidateResource(b.id);
      }
      schedule(immediate: true);
    }
    await persist();
    if (!disposed && identical(project, captured) && navigation == _opening) {
      notifyListeners();
    }
    if (!result.complete) {
      throw CoreFailure(
        'save.partial',
        'Published: ${result.published.join(', ')}. Failed: ${result.failed}. Not attempted: ${result.notAttempted.join(', ')}. Recovery intent: ${result.journal}',
      );
    }
  }

  Future<void> undo() async {
    final owner = project, navigation = _opening;
    if (!await flush()) return;
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    _followSemanticTransitions(owner?.store.undo() ?? const []);
    await persist();
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    schedule(immediate: true);
    notifyListeners();
  }

  Future<void> redo() async {
    final owner = project, navigation = _opening;
    if (!await flush()) return;
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    _followSemanticTransitions(owner?.store.redo() ?? const []);
    await persist();
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    schedule(immediate: true);
    notifyListeners();
  }

  Future<void> discardAll() => discardBuffers();
  Future<BufferReloadResult> reloadFromDisk(
    BufferReloadCapture accepted, {
    Future<void> Function()? beforeReload,
  }) async {
    if (disposed || !identical(project, accepted.project)) {
      return const BufferReloadResult(BufferReloadStatus.stale);
    }
    if (draft?.buffer == accepted.buffer.id && draft!.pending) await persist();
    final capturedDraft = draft, capturedForm = form;
    final input = _fieldInputIdentity();
    final preserveInput =
        capturedDraft?.buffer == accepted.buffer.id && capturedDraft!.pending ||
        capturedForm?.target.buffer == accepted.buffer.id;
    final result = await accepted.project.reload(
      accepted.buffer,
      accepted: accepted,
      beforeReload: beforeReload,
      inputCurrent: preserveInput
          ? () =>
                !disposed &&
                identical(project, accepted.project) &&
                identical(draft, capturedDraft) &&
                identical(form, capturedForm) &&
                input == _fieldInputIdentity()
          : null,
    );
    final applied = result.applied;
    if (applied != null && !disposed && identical(project, accepted.project)) {
      Object? recoveryFailure;
      if (capturedDraft != null &&
          capturedDraft.buffer == applied.id &&
          capturedDraft.pending &&
          identical(draft, capturedDraft)) {
        bool ownsDraft() =>
            !disposed &&
            identical(project, applied.project) &&
            identical(draft, capturedDraft);
        try {
          final rebound = await applied.project.recoverPropertyDraft(
            capturedDraft,
          );
          if (ownsDraft()) {
            if (!applied.bufferCurrent) {
              throw CoreFailure(
                'draft.stale',
                'Source changed during disk resolution. Fields remain preserved; review the current source before resuming them.',
              );
            }
            draft = rebound;
            await persist();
          }
        } on CoreFailure catch (failure) {
          if (ownsDraft()) {
            capturedDraft.errors['session'] = failure.message;
            recoveryFailure = failure;
            await persist();
          }
        }
      }
      if (disposed || !identical(project, applied.project)) return result;
      schedule(immediate: true);
      notifyListeners();
      if (draft?.buffer == applied.id && draft!.pending ||
          form?.target.buffer == applied.id) {
        return BufferReloadResult(
          result.status,
          applied: applied,
          failure: recoveryFailure,
        );
      }
      await recovery.retireIfCurrent(
        applied.id,
        () =>
            !disposed && identical(project, applied.project) && applied.current,
      );
    }
    return result;
  }

  Future<void> discardBuffers({Set<String>? only}) async {
    if (disposed) return;
    final owner = project, navigation = _opening;
    if (owner == null) return;
    final saving = _saving;
    if (saving != null) {
      final captured = {
        for (final b in owner.store.fileBuffers) b: b.generation,
      };
      try {
        await saving;
      } on Object {
        /* Its caller reports the save failure. */
      }
      if (disposed ||
          !identical(project, owner) ||
          navigation != _opening ||
          captured.entries.any((e) => e.key.generation != e.value)) {
        return;
      }
    }
    final selected = owner.store.fileBuffers
        .where(
          (b) =>
              (b.present || b.dirty) && (only == null || only.contains(b.id)),
        )
        .toList();
    final pendingBuffers = publications.pendingFileBuffers(owner);
    final pending = selected.any(pendingBuffers.contains);
    if (pending ||
        owner.fileMoveBuffersFor(selected).any((b) => b.hasFileIntent)) {
      final navigation = _opening;
      final rootName = owner.roots
          .where((entry) => entry.id == root)
          .firstOrNull
          ?.name;
      final generations = {
        for (final b in owner.store.fileBuffers) b: b.generation,
      };
      await discardDrafts();
      if (disposed || !identical(project, owner) || navigation != _opening) {
        return;
      }
      if (generations.entries.any((e) => e.key.generation != e.value)) return;
      if (pending) await publications.abandonFileMoves(owner);
      if (disposed ||
          !identical(project, owner) ||
          navigation != _opening ||
          generations.entries.any((e) => e.key.generation != e.value)) {
        return;
      }
      _followSemanticTransitions(
        owner.discardFileChanges(
          additionally: {...selected, ...pendingBuffers},
        ),
      );
      if (pending) {
        owner.reconcileRootConfiguration();
        final restored = owner.roots
            .where((entry) => entry.name == rootName)
            .firstOrNull;
        if (restored != null && restored.id != root) {
          await selectRoot(restored.id);
        }
      }
      await persist();
      schedule(immediate: true);
      notifyListeners();
      return;
    }
    final captures = [for (final b in selected) owner.captureReload(b)];
    await discardDrafts();
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    // A late discard decision cannot erase input entered during persistence.
    if (captures.any((capture) => !capture.current)) return;
    for (final b in selected) {
      owner.store.adopt(b, b.baseline, hasBom: b.baselineHasBom);
    }
    owner.store.retireHistory(selected.map((b) => b.id).toSet());
    final discarded = [for (final b in selected) owner.captureReload(b)];
    for (final capture in discarded) {
      await recovery.retireIfCurrent(
        capture.id,
        () => !disposed && identical(project, owner) && capture.current,
      );
    }
    if (disposed || !identical(project, owner) || navigation != _opening) {
      return;
    }
    schedule(immediate: true);
    notifyListeners();
  }

  Future<void> shutdown() async {
    final previous = _shutdown;
    if (previous != null) return previous;
    final current = _closeOwnedWorkspace();
    _shutdown = current;
    try {
      await current;
    } on Object {
      if (identical(_shutdown, current)) _shutdown = null;
      rethrow;
    }
  }

  Future<void> _closeOwnedWorkspace() async {
    _shuttingDown = true;
    _pendingOpen = null;
    _context++;
    _debounce?.cancel();
    _monitor?.cancel();
    try {
      await _saving;
      _opening++;
      await persist(all: true);
      await persistView();
    } on Object {
      _shuttingDown = false;
      if (!_disposed && project != null) {
        _monitor = Timer.periodic(
          const Duration(seconds: 30),
          (_) => _pollDisk(),
        );
        schedule(immediate: true);
      }
      rethrow;
    }
    _disposed = true;
    checking = false;
    checkingSemantics = false;
    if (project case final previous?) {
      publications.releaseProject(previous);
      recovery.releaseProject(previous.recoveryOwner);
      previous.close();
    }
    await engine.close();
  }

  @override
  void dispose() {
    _disposed = true;
    checking = false;
    checkingSemantics = false;
    _pendingOpen = null;
    _debounce?.cancel();
    _monitor?.cancel();
    super.dispose();
  }
}
