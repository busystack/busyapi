import 'dart:convert';
import 'dart:io';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:test/test.dart';

import 'test_support.dart';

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
  test('captured fragment occurrences publish without a duplicate source file', () async {
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-fragment-review-',
    );
    addTearDown(() => directory.delete(recursive: true));
    final input = await Directory('${directory.path}/input').create();
    final api = File('${input.path}/api.json'),
        model = File('${input.path}/model.json');
    const modelText =
        r'{"$id":"https://schemas.invalid/delivered","type":"invalid-unentered-root","$defs":{"Used":{"type":"integer","enum":[9007199254740993.00]},"Unused":{"$anchor":"spare","type":"string"}},"Example":{"value":{"exact":9007199254740993.00,"$ref":"literal-only"}}}';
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
    final review = await project.prepareMigration(
      api.uri.toString(),
      '${directory.path}/published',
      targetVersion: '3.2.1',
    );
    addTearDown(review.close);
    expect(review.publishable, true, reason: '${review.result}');
    expect(
      (review.result['changes'] as List).cast<Map>().any(
        (change) => change['resource'] == model.uri.toString(),
      ),
      false,
    );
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
      final schema = {
        'type': 'object',
        'required': ['value'],
        'properties': {
          'value': {'type': 'string', 'readOnly': true},
        },
      };
      final original = jsonEncode({
        'openapi': '3.0.4',
        'info': {'title': 'Derived schema review', 'version': '1'},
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
        final derived = changes.firstWhere(
          (change) => change.containsKey('createdFrom'),
        );
        switch (corruption) {
          case 'missing-owner':
            derived.remove('createdFrom');
            break;
          case 'unknown-owner':
            derived['createdFrom'] = 'file:///not-captured/api.json';
            break;
          case 'existing-resource':
            derived['resource'] = file.uri.toString();
            break;
          case 'duplicate-destination':
            derived['destination'] = changes.first['destination'];
            break;
          case 'invented-before':
            derived['before'] = 'not a captured source';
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
          targetVersion: '3.1.2',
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
    });
  }
}
