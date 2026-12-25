import 'dart:convert';
import 'dart:io';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:test/test.dart';

import 'test_support.dart';

const _fragmentModelText =
    r'{"$id":"https://schemas.invalid/delivered","type":"invalid-unentered-root","$defs":{"Used":{"type":"integer","enum":[9007199254740993.00]},"Unused":{"$anchor":"spare","type":"string"}},"Example":{"value":{"exact":9007199254740993.00,"$ref":"literal-only"}}}';

class _ChangedDerivedReview extends EngineProcess {
  _ChangedDerivedReview(this.change)
    : super(executable: runtimeNode, helper: runtimeHelper);

  final void Function(Map<String, dynamic>) change;

  @override
  Future<Map<String, dynamic>> request(
    String method,
    Map<String, Object?> params, {
    String? requestId,
  }) async {
    final result = await super.request(method, params, requestId: requestId);
    if (method != 'planMigration' || result['complete'] != true) return result;
    final changed = jsonDecode(jsonEncode(result)) as Map<String, dynamic>;
    change(changed);
    return changed;
  }
}

void main() {
  test('captured fragment occurrences retain declared resources after cold publication', () async {
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-fragment-review-',
    );
    addTearDown(() => directory.delete(recursive: true));
    final input = await Directory('${directory.path}/input').create();
    final api = File('${input.path}/api.json'),
        model = File('${input.path}/model.json');
    const modelText = _fragmentModelText;
    await model.writeAsString(modelText);
    final original = jsonEncode({
      'openapi': '3.1.2',
      'info': {'title': 'Delivered fragments', 'version': '1'},
      'paths': {},
      'components': {
        'schemas': {
          'Use': {
            r'$ref':
                'model.json#/'
                r'$defs'
                '/Used',
          },
        },
        'examples': {
          'Data': {r'$ref': 'model.json#/Example'},
        },
      },
    });
    await api.writeAsString(original);
    final engine = EngineProcess(
      executable: runtimeNode,
      helper: runtimeHelper,
    );
    addTearDown(engine.close);
    final project = await BusyProject.open(api.path, engine);
    addTearDown(project.close);
    Future<void> anchorOutcomes(BusyProject owner, String root) async {
      final buffer = await owner.buffer(root);
      final before = buffer.text, wasDirty = buffer.dirty;
      final value = jsonDecode(before) as Map;
      ((value['components'] as Map)['schemas'] as Map)['Anchor'] = {
        r'$ref': 'https://schemas.invalid/delivered#spare',
      };
      owner.store.replace(root, jsonEncode(value));
      try {
        // Adding a reference changes the acquisition requirements. Collect its
        // actual closure before evaluating, including the moved ID mapping.
        AnalysisSnapshot? capture;
        final checked = await owner.check(
          root,
          onSnapshot: (snapshot) => capture = snapshot,
        );
        expect(checked['status'], 'complete', reason: '$checked');
        final evaluated = await engine.request('evaluateSchemas', {
          ...capture!.toJson(),
          'runtimeInstances': [
            for (final text in ['"kept"', '7'])
              {
                'subject': 'response-body',
                'location': 'Anchor',
                'text': text,
                'schema': {
                  'resource': root,
                  'pointer': '/components/schemas/Anchor',
                },
              },
          ],
        });
        expect(evaluated['complete'], true, reason: '$evaluated');
        final outcomes = (evaluated['runtimeEvaluations'] as List).cast<Map>();
        expect(outcomes.every((outcome) => outcome['complete'] == true), true);
        expect(outcomes.map((outcome) => outcome['valid']), [true, false]);
      } finally {
        owner.store.undo();
        expect(buffer.text, before);
        expect(buffer.dirty, wasDirty);
      }
    }

    await anchorOutcomes(project, api.uri.toString());
    final review = await project.prepareMigration(
      api.uri.toString(),
      '${directory.path}/published',
      targetVersion: '3.2.1',
    );
    addTearDown(review.close);
    expect(review.publishable, true, reason: '${review.result}');
    final created = review.changes.where((change) => change.isCreated).toList();
    expect(
      created,
      isNotEmpty,
      reason: 'The declared fragment requires an actual Schema resource',
    );
    for (final change in created) {
      expect([
        api.uri.toString(),
        model.uri.toString(),
      ], contains(change.createdFrom));
      expect(change.before, '');
    }
    await review.publish();
    expect(await api.readAsString(), original);
    expect(await model.readAsString(), modelText);
    await Directory(review.destination).rename('${directory.path}/moved');
    await input.rename('${directory.path}/hidden-originals');
    final copy = await BusyProject.open('${directory.path}/moved', engine);
    addTearDown(copy.close);
    AnalysisSnapshot? captured;
    final checked = await copy.check(
      copy.roots.single.id,
      onSnapshot: (snapshot) => captured = snapshot,
    );
    expect(checked['status'], 'complete', reason: '$checked');
    await anchorOutcomes(copy, copy.roots.single.id);
    final evaluated = await engine.request('evaluateSchemas', {
      ...captured!.toJson(),
      'runtimeInstances': [
        for (final text in ['9007199254740993', '0'])
          {
            'subject': 'response-body',
            'location': text,
            'text': text,
            'schema': {
              'resource': copy.roots.single.id,
              'pointer': '/components/schemas/Use',
            },
          },
      ],
    });
    expect(evaluated['complete'], true, reason: '$evaluated');
    expect(
      (evaluated['runtimeEvaluations'] as List)
          .cast<Map>()
          .map((value) => value['valid'])
          .toList(),
      [true, false],
    );
  });
  for (final corruption in [
    'missing-owner',
    'unknown-owner',
    'existing-resource',
    'duplicate-destination',
    'invented-before',
    'missing-capture',
    'duplicate-capture',
    'unknown-capture',
    'changed-capture-identity',
    'changed-capture-generation',
  ]) {
    test('Core rejects derived migration resource $corruption', () async {
      final directory = await Directory.systemTemp.createTemp(
        'busyapi-migration-derived-',
      );
      addTearDown(() => directory.delete(recursive: true));
      final file = File('${directory.path}/api.json');
      final ownerCorruption = const {
        'missing-owner',
        'unknown-owner',
        'existing-resource',
        'duplicate-destination',
        'invented-before',
      }.contains(corruption);
      final model = File('${directory.path}/model.json');
      if (ownerCorruption) await model.writeAsString(_fragmentModelText);
      final schema = {
        'type': 'object',
        'required': ['value'],
        'properties': {
          'value': {'type': 'string', 'readOnly': true},
        },
      };
      final original = jsonEncode({
        'openapi': ownerCorruption ? '3.1.2' : '3.0.4',
        'info': {'title': 'Derived schema review', 'version': '1'},
        if (ownerCorruption)
          'components': {
            'schemas': {
              'Use': {r'$ref': r'model.json#/$defs/Used'},
            },
          },
        'paths': {
          '/value': {
            'post': {
              'requestBody': {
                'content': {
                  'application/json': {'schema': schema},
                },
              },
              'responses': {
                '200': {
                  'description': 'Reply',
                  'content': {
                    'application/json': {'schema': schema},
                  },
                },
              },
            },
          },
        },
      });
      await file.writeAsString(original);
      var altered = false;
      final engine = _ChangedDerivedReview((result) {
        final changes = (result['changes'] as List).cast<Map>();
        final derived = ownerCorruption
            ? changes.firstWhere((change) => change.containsKey('createdFrom'))
            : null;
        if (derived != null) {
          expect(
            (result['affectedResources'] as List).cast<Map>().map(
              (capture) => capture['resource'],
            ),
            contains(derived['createdFrom']),
          );
          expect(derived['before'], '');
        }
        switch (corruption) {
          case 'missing-owner':
            derived!.remove('createdFrom');
            break;
          case 'unknown-owner':
            derived!['createdFrom'] = 'file:///not-captured/api.json';
            break;
          case 'existing-resource':
            derived!['resource'] = file.uri.toString();
            break;
          case 'duplicate-destination':
            derived!['destination'] = changes.first['destination'];
            break;
          case 'invented-before':
            derived!['before'] = 'not a captured source';
            break;
          case 'missing-capture':
            (result['affectedResources'] as List).removeLast();
            break;
          case 'duplicate-capture':
            (result['affectedResources'] as List).add(
              (result['affectedResources'] as List).first,
            );
            break;
          case 'unknown-capture':
            ((result['affectedResources'] as List).first as Map)['resource'] =
                'file:///not-captured/api.json';
            break;
          case 'changed-capture-identity':
            ((result['affectedResources'] as List).first as Map)['identity'] =
                List.filled(64, '0').join();
            break;
          case 'changed-capture-generation':
            final capture = (result['affectedResources'] as List).first as Map;
            capture['generation'] = (capture['generation'] as int) + 1;
            break;
        }
        altered = true;
      });
      addTearDown(engine.close);
      final project = await BusyProject.open(file.path, engine);
      addTearDown(project.close);
      final destination = '${directory.path}/converted';
      await expectLater(
        project.prepareMigration(
          file.uri.toString(),
          destination,
          targetVersion: ownerCorruption ? '3.2.1' : '3.1.2',
        ),
        throwsA(
          isA<CoreFailure>().having(
            (error) => error.code,
            'code',
            'migration.protocol',
          ),
        ),
      );
      expect(altered, true);
      expect(await Directory(destination).exists(), false);
      expect(await file.readAsString(), original);
      if (ownerCorruption)
        expect(await model.readAsString(), _fragmentModelText);
    });
  }
}
