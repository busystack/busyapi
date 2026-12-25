import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:typed_data';

import 'package:path/path.dart' as p;

import 'model.dart';

/// Configuration keys have no retrieval order. Ordinary Engine aliases do.
List<String> configuredAliasResources(
  Iterable<Map<String, Object?>> resources,
  Map<String, String> mappings,
) => [
  for (final resource in resources)
    if ((resource['aliases'] as List? ?? const []).length > 1 &&
        (resource['aliases'] as List).every(
          (alias) => mappings[alias] == resource['id'],
        ))
      resource['id'] as String,
];

/// Validate acquisition before either live or historical IO adopts its alias
/// order. The returned metadata belongs in a new final immutable snapshot.
Map<String, List<String>> admitSourceAcquisition(
  Map<String, dynamic> result, {
  required String root,
  required String snapshot,
  required Map<String, Map<String, Object?>> resources,
  required List<String> unorderedAliases,
  Iterable<String>? roots,
}) {
  if (result['snapshot'] != snapshot) {
    throw CoreFailure(
      'engine.snapshot',
      'Source acquisition returned an unrelated snapshot identity',
    );
  }
  final references = result['references'];
  if (result['version'] != 1 ||
      result['rootParsed'] is! bool ||
      result['roots'] is! List ||
      (result['roots'] as List).length > 256 ||
      (result['roots'] as List).any((value) => value is! String) ||
      result['rootParsed'] == true &&
          !(roots ?? [root]).every(
            (id) => (result['roots'] as List).contains(id),
          ) ||
      references is! List ||
      references.length > 2000000 ||
      references.any(
        (value) =>
            value is! Map ||
            value['resource'] is! String ||
            value['pointer'] is! String ||
            value['keyword'] is! String ||
            value['kind'] is! String ||
            value['resolution'] is! String ||
            value['targetResource'] != null &&
                value['targetResource'] is! String ||
            value['candidateResources'] != null &&
                (value['candidateResources'] is! List ||
                    (value['candidateResources'] as List).any(
                      (candidate) => candidate is! String,
                    )),
      )) {
    throw CoreFailure(
      'engine.source-acquisition',
      'The engine returned invalid source acquisition requirements',
    );
  }
  final aliasOrders = result['aliasOrders'];
  if (aliasOrders is! List ||
      aliasOrders.length !=
          (result['rootParsed'] == true ? unorderedAliases.length : 0)) {
    throw CoreFailure(
      'engine.source-acquisition',
      'The engine returned invalid configured alias ordering',
    );
  }
  final ordered = <String, List<String>>{};
  for (final order in aliasOrders) {
    if (order is! Map ||
        order['resource'] is! String ||
        !unorderedAliases.contains(order['resource']) ||
        ordered.containsKey(order['resource']) ||
        order['aliases'] is! List) {
      throw CoreFailure(
        'engine.source-acquisition',
        'The engine returned invalid configured alias ordering',
      );
    }
    final id = order['resource'] as String,
        aliases = order['aliases'] as List,
        original = resources[id]!['aliases'] as List,
        findings = result['findings'];
    final pending =
        aliases.isEmpty &&
        findings is List &&
        findings.any(
          (finding) =>
              finding is Map &&
              ((finding['resource'] == id || finding['resource'] == root) &&
                      finding['category'] == 'syntax' ||
                  finding['resource'] == root &&
                      finding['category'] == 'openapi' &&
                      const {
                        'version.missing',
                        'version.malformed',
                        'version.conflicting',
                        'version.unsupported',
                      }.contains(finding['code'])),
        );
    if (!pending &&
        (aliases.length != original.length ||
            aliases.any(
              (alias) => alias is! String || !original.contains(alias),
            ) ||
            aliases.toSet().length != aliases.length)) {
      throw CoreFailure(
        'engine.source-acquisition',
        'The engine returned unrelated configured aliases',
      );
    }
    ordered[id] = List<String>.from(aliases);
  }
  return ordered;
}

Future<Map<String, dynamic>> _decodeFrame(Uint8List bytes) async {
  Map<String, dynamic> decode() =>
      jsonDecode(utf8.decode(bytes)) as Map<String, dynamic>;
  return bytes.length < 262144 ? decode() : Isolate.run(decode);
}

Future<Uint8List> _encodeRequest(Map<String, Object?> value, bool large) async {
  Uint8List encode() => utf8.encode(jsonEncode(value));
  return large ? Isolate.run(encode) : encode();
}

Future<Map<String, String>> _runtimeAdmission(
  String helper,
  bool resourcePackage,
) => Isolate.run(() async {
  final directory = File(helper).parent;
  if (resourcePackage) {
    final descriptor = File(
      p.join(p.dirname(p.dirname(directory.path)), 'loader-runtime.json'),
    );
    if (await descriptor.length() > 1024 * 1024) throw const FormatException();
    final value = jsonDecode(await descriptor.readAsString()) as Map;
    if (value['version'] != 1 ||
        value['producer'] != 'busyapi-resource-package-runtime' ||
        value['files'] is! Map ||
        value['identity'] !=
            textIdentity(jsonEncode({...value}..remove('identity'))))
      throw const FormatException();
    final file = File(helper);
    if (await file.length() > 64 * 1024 * 1024) throw const FormatException();
    final identity = contentIdentity(await file.readAsBytes());
    if (identity != value['files']['libexec/busyapi/engine.cjs'])
      throw const FormatException();
    return <String, String>{'engine.cjs': identity};
  }
  final receiptFile = File(p.join(directory.path, 'build.json'));
  if (await receiptFile.length() > 8 * 1024 * 1024)
    throw const FormatException();
  final receipt = jsonDecode(await receiptFile.readAsString()) as Map;
  if (receipt['version'] != 1 ||
      receipt['node'] != '24.15.0' ||
      jsonEncode(receipt['runtimeEntrypoints']) !=
          jsonEncode(EngineProcess._runtimeEntries))
    throw const FormatException();
  final expected = {
    'engine.cjs': receipt['helperSha256'],
    'conversion-worker.cjs': receipt['conversionHelperSha256'],
    'policy-worker.cjs': receipt['policyHelperSha256'],
    'mock-server.cjs': receipt['mockHelperSha256'],
  };
  final files = <String, String>{};
  for (final name in EngineProcess._runtimeEntries) {
    final file = File(
      name == 'engine.cjs' ? helper : p.join(directory.path, name),
    );
    if (await file.length() > 64 * 1024 * 1024) throw const FormatException();
    final identity = contentIdentity(await file.readAsBytes());
    if (identity != expected[name]) throw const FormatException();
    files[name] = identity;
  }
  return files;
});

class _EngineRequest {
  _EngineRequest(this.id, this.method, this.params, this.cost, this.epoch);
  final String id, method;
  final Map<String, Object?> params;
  final int cost, epoch;
  final result = Completer<Map<String, dynamic>>();
  final released = Completer<void>();
  Timer? deadline;
  bool sent = false, cancelled = false;
  bool get control => const [
    'hello',
    'cancel',
    'shutdown',
    'responseStreamClose',
  ].contains(method);
}

typedef EngineProcessStarter = Future<Process> Function(
  String executable,
  List<String> arguments, {
  required Map<String, String> environment,
  required bool includeParentEnvironment,
  required String workingDirectory,
  required bool runInShell,
});

class EngineProcess {
  static const protocol = 2;
  static const _runtimeEntries = [
    'engine.cjs',
    'conversion-worker.cjs',
    'policy-worker.cjs',
    'mock-server.cjs',
  ];
  Map<String, String> _runtimeFiles = const {};
  bool _resourcePackage = false;
  String? get helperIdentity => _runtimeFiles['engine.cjs'];

  Future<({String identity, Map<String, String> files})> _admitRuntime() async {
    try {
      final files = Map<String, String>.unmodifiable(
        await _runtimeAdmission(helper, _resourcePackage),
      );
      final identity = textIdentity(
        jsonEncode({
          'protocol': protocol,
          'profile': _resourcePackage ? 'resource-package' : 'application',
          'files': files,
        }),
      );
      if (assetIdentity != null && assetIdentity != identity)
        throw const FormatException();
      return (identity: identity, files: files);
    } on Object {
      throw CoreFailure(
        'engine.assets.cohort',
        'The packaged contract helper cohort is missing, changed or incompatible',
      );
    }
  }

  Future<void> verifyHelper(String path, String entry) async {
    await start();
    try {
      final expected = _runtimeFiles[entry], file = File(path);
      if (expected == null ||
          await file.length() > 64 * 1024 * 1024 ||
          contentIdentity(await file.readAsBytes()) != expected)
        throw const FormatException();
    } on Object {
      throw CoreFailure(
        'engine.assets.cohort',
        'The selected helper does not belong to the admitted runtime cohort',
      );
    }
  }

  /// The existing independently relocated read-only export has its own
  /// verified one-engine inventory; it never gains conversion or policy assets.
  factory EngineProcess.resourcePackage({String? applicationExecutable}) =>
      EngineProcess.bundled(applicationExecutable: applicationExecutable)
        .._resourcePackage = true;

  /// Desktop bundles and compiled CLI use the same relocatable asset layout.
  /// Neither the current directory nor a globally installed Node is consulted.
  factory EngineProcess.bundled({String? applicationExecutable}) {
    final directory = p.dirname(
      applicationExecutable ?? Platform.resolvedExecutable,
    );
    return EngineProcess(
      executable: p.join(directory, 'libexec', 'busyapi', 'node'),
      helper: p.join(directory, 'libexec', 'busyapi', 'engine.cjs'),
    );
  }

  EngineProcess({
    required String executable,
    required String helper,
    this.timeout = const Duration(seconds: 20),
    EngineProcessStarter? processStarter,
  }) : _processStarter = processStarter ?? Process.start,
       executable = File(executable).absolute.path,
       helper = File(helper).absolute.path;
  final String executable, helper;
  final EngineProcessStarter _processStarter;
  final Duration timeout;
  Process? _process;
  Future<void>? _starting, _stopping, _closing;
  bool _closed = false;
  int _serial = 0;
  String? _assetIdentity;
  String? get assetIdentity => _assetIdentity;
  final _pending = <String, _EngineRequest>{};
  final _cancelling = <String, Future<void>>{};
  int _retainedRequestBytes = 0;
  final _header = <int>[];
  final _body = BytesBuilder(copy: false);
  int? _frameSize;
  int _processEpoch = 0;
  int logBytes = 0;
  final _cancelled = <String>{};
  Future<void> start() async {
    if (_closed) {
      throw CoreFailure('engine.closed', 'Engine has been shut down');
    }
    final stopping = _stopping, retiringStart = _starting;
    if (stopping != null) {
      await stopping;
      if (retiringStart != null && identical(_starting, retiringStart)) {
        try {
          await retiringStart;
        } on Object {
          // This is the retired handshake; a replacement starts below.
        }
      }
    }
    if (_closed)
      throw CoreFailure('engine.closed', 'Engine has been shut down');
    if (_starting != null) return _starting;
    if (_process != null) return;
    _starting = _launch();
    try {
      await _starting;
    } finally {
      _starting = null;
    }
  }

  Future<void> _launch() async {
    final missing = <String>[
      if (!await File(executable).exists()) 'Node 24.15.0 runtime: $executable',
      if (!await File(helper).exists()) 'contract helper: $helper',
    ];
    if (missing.isNotEmpty) {
      throw CoreFailure(
        'engine.assets',
        'Required contract assets are missing:\n${missing.join('\n')}\n'
            'Rebuild the Linux bundle with its contract assets, or reinstall '
            'the complete application. Project files have not been removed.',
      );
    }
    final admission = await _admitRuntime();
    final env = Map<String, String>.from(Platform.environment)
      ..removeWhere(
        (key, _) =>
            key.startsWith('NODE_') ||
            key.startsWith('NPM_') ||
            key.startsWith('npm_') ||
            key.startsWith('LD_') ||
            key.startsWith('DYLD_') ||
            key == 'LD_LIBRARY_PATH' ||
            key == 'DYLD_INSERT_LIBRARIES' ||
            key == 'OPENSSL_CONF' ||
            key == 'OPENSSL_MODULES' ||
            key == 'OPENSSL_ENGINES',
      );
    final process = await _processStarter(
      executable,
      ['--disable-proto=throw', helper],
      environment: env,
      includeParentEnvironment: false,
      workingDirectory: File(helper).parent.path,
      runInShell: false,
    );
    if (_closed) {
      process.kill(ProcessSignal.sigkill);
      await process.exitCode;
      throw CoreFailure('engine.closed', 'Engine has been shut down');
    }
    _process = process;
    unawaited(
      process.stdin.done.then<void>(
        (_) {},
        onError: (Object error) {
          if (identical(_process, process)) {
            _fail('engine.input', 'Helper input closed unexpectedly');
          }
        },
      ),
    );
    _processEpoch++;
    final epoch = _processEpoch;
    _header.clear();
    _body.clear();
    _frameSize = null;
    // Await decoding before accepting another stdout chunk. The stream pauses
    // at that boundary, so a valid burst needs no second response queue.
    process.stdout
        .asyncMap((data) async {
          if (identical(_process, process)) await _receive(data);
        })
        .listen(
          (_) {},
          onError: (_) {
            if (identical(_process, process)) {
              _fail('engine.output', 'Cannot read helper output');
            }
          },
          onDone: () {
            if (identical(_process, process) &&
                (_header.isNotEmpty || _frameSize != null)) {
              _fail('engine.truncated', 'Helper output was truncated');
            }
          },
        );
    process.stderr.listen((data) {
      if (identical(_process, process))
        logBytes = (logBytes + data.length).clamp(0, 8192);
    }); // Never retain user data from helper logs.
    unawaited(
      process.exitCode.then((code) {
        if (identical(_process, process)) {
          _process = null;
          _fail('engine.exit', 'Contract engine exited ($code)');
        }
      }),
    );
    late Map<String, dynamic> hello;
    try {
      hello = await _send('hello', {
        'cohort': {
          'identity': admission.identity,
          'profile': _resourcePackage ? 'resource-package' : 'application',
          'files': admission.files,
        },
      });
    } on Object {
      await _kill(epoch: epoch);
      rethrow;
    }
    if (hello['protocol'] != protocol ||
        hello['cohortIdentity'] != admission.identity ||
        hello['engineVersion'] != '0.1.0' ||
        hello['nodeVersion'] != '24.15.0' ||
        hello['range'] != 'half-open' ||
        hello['lineBase'] != 1 ||
        hello['columnBase'] != 1 ||
        hello['bom'] != 'excluded' ||
        hello['offsetUnit'] != 'utf16' ||
        hello['lineEndings'] != 'raw') {
      await _kill(epoch: epoch);
      throw CoreFailure(
        'engine.handshake',
        'Incompatible contract engine protocol',
      );
    }
    _runtimeFiles = admission.files;
    _assetIdentity = admission.identity;
  }

  Future<void> _receive(List<int> data) async {
    final epoch = _processEpoch;
    final bytes = data is Uint8List ? data : Uint8List.fromList(data);
    var offset = 0;
    while (offset < bytes.length) {
      if (epoch != _processEpoch) return;
      if (_frameSize == null) {
        while (_header.length < 4 && offset < bytes.length) {
          _header.add(bytes[offset++]);
        }
        if (_header.length < 4) return;
        final size = ByteData.sublistView(Uint8List.fromList(_header))
            .getUint32(0);
        _header.clear();
        if (size > 64 * 1024 * 1024 || size < 2) {
          _fail('engine.frame', 'Malformed helper frame');
          unawaited(_kill());
          return;
        }
        _frameSize = size;
      }
      final count = (_frameSize! - _body.length).clamp(
        0,
        bytes.length - offset,
      );
      _body.add(Uint8List.sublistView(bytes, offset, offset + count));
      offset += count;
      if (_body.length < _frameSize!) return;
      final frame = _body.takeBytes();
      _frameSize = null;
      await _acceptFrame(frame, epoch);
    }
  }

  Future<void> _acceptFrame(Uint8List frame, int epoch) async {
    if (epoch != _processEpoch || _process == null) return;
    try {
      final value = await _decodeFrame(frame);
      if (epoch != _processEpoch || _process == null) return;
      if (value['protocol'] != protocol || value['id'] is! String) {
        throw const FormatException();
      }
      final request = _pending[value['id']];
      if (request == null) return;
      if (!request.sent) throw const FormatException();
      if (value['ok'] == true && value['result'] is Map) {
        if (!request.result.isCompleted) {
          request.result.complete(
            Map<String, dynamic>.from(value['result'] as Map),
          );
        }
      } else {
        if (!request.result.isCompleted) {
          final error = value['error'];
          if (error is! Map) throw const FormatException();
          final kind = CoreFailureKind.fromWire(error['kind']);
          final source = error['source'];
          CoreFailureSource? location;
          if (source != null) {
            if (source is! Map ||
                source['resource'] is! String ||
                source['pointer'] is! String ||
                source['range'] is! List)
              throw const FormatException();
            final range = source['range'] as List;
            if (range.length != 2 ||
                range.any((value) => value is! int) ||
                (range[0] as int) < 0 ||
                (range[1] as int) < (range[0] as int))
              throw const FormatException();
            location = CoreFailureSource(
              source['resource'] as String,
              source['pointer'] as String,
              SourceRange(range[0] as int, range[1] as int),
            );
          }
          request.result.completeError(
            CoreFailure(
              (error['code'] as String?) ?? 'engine.error',
              (error['message'] as String?) ?? 'Engine rejected the request',
              kind: kind,
              source: location,
            ),
          );
        }
      }
      _release(request);
    } on Object {
      if (epoch != _processEpoch || _process == null) return;
      _fail('engine.json', 'Malformed helper response');
      unawaited(_kill(epoch: epoch));
    }
  }

  Future<Map<String, dynamic>> _send(
    String method,
    Map<String, Object?> params, {
    String? requestId,
  }) async {
    final control = const [
      'hello',
      'cancel',
      'shutdown',
      'responseStreamClose',
    ].contains(method);
    if (_closed && !control) {
      throw CoreFailure('engine.closed', 'Engine has been shut down');
    }
    if (_process == null) {
      throw CoreFailure('engine.stopped', 'Contract engine is not running');
    }
    var id = requestId ?? '${++_serial}';
    if (requestId == null) {
      while (_pending.containsKey(id) ||
          _cancelled.contains(id) ||
          _cancelling.containsKey(id)) {
        id = '${++_serial}';
      }
    } else if (_pending.containsKey(id) || _cancelling.containsKey(id)) {
      throw CoreFailure(
        'engine.identity',
        'A pending request already owns that identity',
      );
    }
    // Capture mutable containers before waiting. Strings are immutable/shared;
    // callers cannot retarget a queued snapshot by changing a list or map.
    var cost = 0, nodes = 0;
    Object? capture(Object? value, int depth) {
      if (++nodes > 400000 || depth > 256) {
        throw CoreFailure(
          'engine.limit',
          'Request structure exceeds its limit',
        );
      }
      cost += value is String ? value.length * 2 : 32;
      if ((control ? cost : _retainedRequestBytes + cost) >
          (control ? 65536 : 128 * 1024 * 1024)) {
        throw CoreFailure('engine.limit', 'Captured request memory is full');
      }
      if (value is List) {
        return List<Object?>.unmodifiable([
          for (final item in value) capture(item, depth + 1),
        ]);
      }
      if (value is Map<String, Object?>) {
        return Map<String, Object?>.unmodifiable({
          for (final entry in value.entries)
            capture(entry.key, depth + 1) as String: capture(
              entry.value,
              depth + 1,
            ),
        });
      }
      if (value == null || value is String || value is bool || value is num) {
        return value;
      }
      throw CoreFailure(
        'engine.input',
        'Request contains an unsupported value',
      );
    }

    if (_pending.values.where((r) => r.control == control).length >= 8) {
      throw CoreFailure(
        'engine.queue',
        'Bounded transport request capacity is full',
      );
    }
    final frozen = capture(params, 0) as Map<String, Object?>;
    final request = _EngineRequest(id, method, frozen, cost, _processEpoch);
    if (!control) _retainedRequestBytes += cost;
    _pending[id] = request;
    // Correlation owns the deadline through encoding, execution and reply.
    request.result.future.ignore();
    request.deadline = Timer(timeout, () {
      if (!_pending.containsKey(id)) return;
      request.cancelled = true;
      if (!request.result.isCompleted) {
        request.result.completeError(
          CoreFailure('engine.timeout', 'Analysis exceeded the time limit'),
        );
      }
      if (request.sent) {
        if (request.control) {
          unawaited(_kill(epoch: request.epoch));
        } else {
          // Keep its data capacity until actual termination acknowledgement.
          unawaited(cancel(id));
        }
      }
    });
    // Node owns execution admission and ordering. Dart retains only bounded
    // immutable transport captures until reply or acknowledged cancellation.
    unawaited(_dispatch(request));
    return request.result.future;
  }

  void _release(_EngineRequest request) {
    if (!identical(_pending[request.id], request)) return;
    _pending.remove(request.id);
    if (!request.control) _retainedRequestBytes -= request.cost;
    request.deadline?.cancel();
    if (!request.released.isCompleted) request.released.complete();
  }

  Future<void> _dispatch(_EngineRequest request) async {
    final process = _process, epoch = _processEpoch, params = request.params;
    final large =
        (params['resources'] as List? ?? []).fold<int>(
          0,
          (n, r) => n + ((r as Map)['text'] as String? ?? '').length,
        ) >=
        262144;
    late Uint8List payload;
    try {
      payload = await _encodeRequest({
        'protocol': protocol,
        'id': request.id,
        'method': request.method,
        'params': params,
      }, large);
    } on Object {
      if (!request.result.isCompleted) {
        request.result.completeError(
          CoreFailure('engine.input', 'Cannot encode helper request'),
        );
      }
      _release(request);
      return;
    }
    if (request.cancelled || _closed && !request.control) {
      if (!request.result.isCompleted) {
        request.result.completeError(
          CoreFailure('engine.closed', 'Engine has been shut down'),
        );
      }
      _release(request);
      return;
    }
    if (epoch != _processEpoch ||
        !identical(process, _process) ||
        !identical(_pending[request.id], request)) {
      return;
    }
    if (payload.length > 64 * 1024 * 1024) {
      request.result.completeError(
        CoreFailure('engine.limit', 'Encoded request exceeds its frame limit'),
      );
      _release(request);
      return;
    }
    final header = ByteData(4)..setUint32(0, payload.length);
    try {
      request.sent = true;
      process!.stdin.add(header.buffer.asUint8List());
      process.stdin.add(payload);
    } on Object {
      if (epoch != _processEpoch) return;
      _fail('engine.input', 'Cannot write helper request');
      unawaited(_kill(epoch: epoch));
    }
  }

  Future<Map<String, dynamic>> request(
    String method,
    Map<String, Object?> params, {
    String? requestId,
  }) async {
    await start();
    while (_starting != null) {
      // A session may have retired between the earlier readiness and this
      // continuation. Join its replacement handshake before sending data.
      await start();
    }
    if (requestId != null && _cancelled.remove(requestId)) {
      throw CoreFailure('cancelled', 'Request cancelled before dispatch');
    }
    return _send(method, params, requestId: requestId);
  }

  Future<void> cancelPrefix(String prefix) async {
    // Mark every captured owner before awaiting termination. An encoding
    // sibling must not be sent while cancellation waits for the worker.
    await Future.wait([
      for (final id
          in _pending.keys.where((id) => id.startsWith(prefix)).toList())
        cancel(id),
    ]);
  }

  Future<void> cancel(String id) {
    final existing = _cancelling[id];
    if (existing != null) return existing;
    final request = _pending[id];
    if (request == null) {
      _cancelled.add(id);
      if (_cancelled.length > 128) _cancelled.remove(_cancelled.first);
      return Future.value();
    }
    request.cancelled = true;
    if (!request.sent) {
      if (!request.result.isCompleted) {
        request.result.completeError(
          CoreFailure('cancelled', 'Request cancelled before dispatch'),
        );
      }
      return request.released.future;
    }
    final stopped = _cancelSent(request);
    _cancelling[id] = stopped;
    unawaited(
      stopped.whenComplete(() {
        if (identical(_cancelling[id], stopped)) _cancelling.remove(id);
      }),
    );
    return stopped;
  }

  Future<void> _cancelSent(_EngineRequest request) async {
    try {
      await _send('cancel', {'id': request.id});
      if (!request.result.isCompleted) {
        request.result.completeError(
          CoreFailure('cancelled', 'Request cancelled'),
        );
      }
      _release(request);
    } on Object {
      await _kill(epoch: request.epoch);
    }
  }

  void _fail(String code, String message) {
    final all = _pending.values.toList();
    _pending.clear();
    _retainedRequestBytes = 0;
    for (final request in all) {
      request.deadline?.cancel();
      if (!request.result.isCompleted) {
        request.result.completeError(CoreFailure(code, message));
      }
      if (!request.released.isCompleted) request.released.complete();
    }
  }

  Future<void> _kill({int? epoch}) {
    if (epoch != null && epoch != _processEpoch) return Future.value();
    final stopping = _stopping;
    if (stopping != null) return stopping;
    final process = _process;
    if (process == null) return Future.value();
    _process = null;
    _processEpoch++;
    // Release only this session, synchronously, before replacement is possible.
    _fail('engine.stopped', 'Contract engine stopped');
    process.kill(ProcessSignal.sigkill);
    final termination = process.exitCode.then<void>((_) {});
    _stopping = termination;
    return termination.whenComplete(() {
      if (identical(_stopping, termination)) _stopping = null;
    });
  }

  Future<void> close() => _closing ??= _close();

  Future<void> _close() async {
    if (_closed) return;
    _closed = true;
    final starting = _starting;
    if (starting != null) {
      try {
        await starting;
      } on Object {
        // The launch checks closure before owning the newly started process.
      }
    }
    if (_process != null) {
      try {
        await _send('shutdown', {});
        await _process?.exitCode.timeout(const Duration(seconds: 2));
      } on Object {
        await _kill();
      }
    }
    final stopping = _stopping;
    if (stopping != null) await stopping;
    _fail('engine.closed', 'Contract engine closed');
  }
}
