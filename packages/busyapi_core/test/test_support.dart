import 'dart:io';
import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:test/test.dart';
import 'package:path/path.dart' as p;
import 'package:yaml/yaml.dart';

String get repositoryRoot =>
    p.basename(Directory.current.path) == 'busyapi_core'
    ? p.normalize(p.join(Directory.current.path, '../..'))
    : Directory.current.path;
String get testBundle =>
    Platform.environment['BUSYAPI_TEST_BUNDLE'] ??
    p.join(repositoryRoot, 'build/test-runtime');
// Development process oracles are never installed application assets.
String get fixtureDirectory =>
    Platform.environment['BUSYAPI_TEST_FIXTURE_DIRECTORY'] ??
    p.join(repositoryRoot, 'build/test-runtime');
String get runtimeNode => p.join(testBundle, 'libexec/busyapi/node');
String get runtimeHelper => p.join(testBundle, 'libexec/busyapi/engine.cjs');

/// Read a retained data occurrence from the existing YAML/JSON syntax tree.
/// Published opaque files need not belong to an API's semantic closure.
YamlNode yamlDataNode(YamlNode node, String pointer) {
  if (pointer.isEmpty) return node;
  expect(pointer.startsWith('/'), true);
  for (final part in pointer.substring(1).split('/')) {
    final name = part.replaceAll('~1', '/').replaceAll('~0', '~');
    final YamlNode? child;
    if (node is YamlMap) {
      child = node.nodes[name];
    } else if (node is YamlList) {
      final index = int.tryParse(name);
      expect(index != null && index >= 0 && index < node.nodes.length, true);
      child = node.nodes[index!];
    } else {
      fail('The retained data pointer crosses a scalar: $pointer');
    }
    expect(child, isNotNull, reason: 'Missing retained data: $pointer');
    node = child!;
  }
  return node;
}

/// Controlled transport fixtures use the same actual four-file admission as
/// packaged runtimes. Unused worker entries are explicit inert fixture bytes.
Future<void> writeEngineFixtureInventory(File helper) async {
  final directory = helper.parent;
  final files = <String, String>{};
  for (final name in [
    'engine.cjs',
    'conversion-worker.cjs',
    'policy-worker.cjs',
    'mock-server.cjs',
  ]) {
    final file = name == 'engine.cjs'
        ? helper
        : File(p.join(directory.path, name));
    if (!await file.exists())
      await file.writeAsString('// Unused controlled worker fixture.\n');
    files[name] = sha256.convert(await file.readAsBytes()).toString();
  }
  await File(p.join(directory.path, 'build.json')).writeAsString(
    jsonEncode({
      'version': 1,
      'node': '24.15.0',
      'runtimeEntrypoints': files.keys.toList(),
      'helperSha256': files['engine.cjs'],
      'conversionHelperSha256': files['conversion-worker.cjs'],
      'policyHelperSha256': files['policy-worker.cjs'],
      'mockHelperSha256': files['mock-server.cjs'],
    }),
  );
}

/// Locate a material Schema through canonical native forwarders. Runtime tests
/// still evaluate the original public binding, including its sibling assertions.
/// A requested field selects its actual Schema owner before forwarding further.
Future<Map<String, dynamic>> canonicalSchemaPage(
  BusyProject project,
  String root,
  String resource,
  String pointer, {
  String? field,
}) async {
  const annotations = {
    'title',
    'description',
    'default',
    'example',
    'examples',
    'externalDocs',
    'xml',
    'readOnly',
    'writeOnly',
    'deprecated',
  };
  final seen = <(String, String)>{};
  for (var count = 0; count < 64; count++) {
    expect(
      seen.add((resource, pointer)),
      true,
      reason: 'A canonical Schema forwarder must not form a cycle',
    );
    final page = await project.inspectObject(
      root,
      resource,
      pointer,
      contextKind: 'schema',
    );
    expect(page['kind'], 'schema');
    if (field != null &&
        (page['entries'] as List).whereType<Map>().any(
          (entry) => entry['name'] == field,
        )) {
      return page;
    }
    final references = (page['references'] as List)
        .whereType<Map>()
        .where(
          (reference) =>
              reference['pointer'] == pointer &&
              reference['keyword'] == r'$ref' &&
              reference['kind'] == 'schema' &&
              reference['connection'] == null,
        )
        .toList();
    if (references.isNotEmpty) {
      expect(references, hasLength(1));
      final reference = references.single;
      expect(reference['resolution'], 'resolved');
      final target = reference['target'] as Map;
      expect(target['kind'], 'schema');
      resource = target['resource'] as String;
      pointer = target['pointer'] as String;
      continue;
    }
    final value = jsonDecode(await project.readDataValue(page));
    if (value is Map &&
        value['allOf'] is List &&
        (value['allOf'] as List).length == 1 &&
        value.keys.every(
          (name) =>
              name is String &&
              (name == 'allOf' ||
                  annotations.contains(name) ||
                  name.startsWith('x-')),
        )) {
      pointer += '/allOf/0';
      continue;
    }
    return page;
  }
  fail('Canonical Schema forwarding exceeds 64 captured occurrences');
}

/// Assert a successful source publication through the same journalled publisher
/// used by desktop and CLI. Failure/partial-outcome tests inspect that publisher
/// directly so its honest receipts remain part of their assertions.
Future<void> publishSources(
  BusyProject project,
  Iterable<DocumentBuffer> buffers,
) async {
  final state = await Directory.systemTemp.createTemp(
    'busyapi-publication-test-',
  );
  addTearDown(() => state.delete(recursive: true));
  final result = await PublicationStore(state.path).save(project, buffers);
  expect(
    result.complete,
    true,
    reason: '${result.failed}; unattempted: ${result.notAttempted}',
  );
}

Future<({int code, String output, String error})> runCliWithSecrets(
  List<String> arguments,
  Map<String, String> secrets,
) async {
  final process = await Process.start(
    '$testBundle/busyapi',
    [...arguments, '--secrets-stdin'],
    environment: const {'PATH': '', 'LANG': 'C.UTF-8'},
    includeParentEnvironment: false,
  );
  var exited = false;
  final completion = process.exitCode.then((code) {
    exited = true;
    return code;
  });
  final output = process.stdout.transform(utf8.decoder).join();
  final error = process.stderr.transform(utf8.decoder).join();
  try {
    process.stdin.write(jsonEncode(secrets));
    await process.stdin.close();
    final code = await completion.timeout(const Duration(seconds: 30));
    return (code: code, output: await output, error: await error);
  } finally {
    if (!exited) {
      process.kill();
      await completion.timeout(const Duration(seconds: 5));
    }
  }
}

String coreTestPath(String name) =>
    p.join(repositoryRoot, 'packages/busyapi_core/test', name);

/// Test setup only: never put a fresh executable's writable descriptor in the
/// shared test VM. Another isolate's fork can inherit it until exec/close,
/// causing ETXTBSY even after File.copy has completed in the parent.
/// A separate, awaited coreutils copier cannot expose its descriptor to those
/// forks. This is not a product writer, launch retry or SDK modification.
Future<File> copyExecutableFixture(String source, String destination) async {
  final input = File(source), output = File(destination);
  if (await FileSystemEntity.type(source, followLinks: false) !=
          FileSystemEntityType.file ||
      (await input.stat()).mode & 0x49 == 0 ||
      await FileSystemEntity.type(destination, followLinks: false) !=
          FileSystemEntityType.notFound) {
    throw FileSystemException(
      'Expected an ordinary executable and a new fixture destination',
      destination,
    );
  }
  final before = await sha256.bind(input.openRead()).first;
  final copied = await Process.run(
    '/usr/bin/cp',
    ['--update=none', '--preserve=mode', '--', source, destination],
    environment: const {'PATH': '', 'LANG': 'C.UTF-8'},
    includeParentEnvironment: false,
  );
  if (copied.exitCode != 0 ||
      await FileSystemEntity.type(destination, followLinks: false) !=
          FileSystemEntityType.file ||
      (await output.stat()).mode & 0x1ff != (await input.stat()).mode & 0x1ff ||
      await sha256.bind(output.openRead()).first != before ||
      await sha256.bind(input.openRead()).first != before) {
    throw FileSystemException(
      'Executable fixture copy failed its byte/mode identity check',
      destination,
    );
  }
  return output;
}
