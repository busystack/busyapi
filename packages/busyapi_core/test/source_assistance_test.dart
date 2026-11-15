import 'dart:async';
import 'dart:io';
import 'dart:convert';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:test/test.dart';

import 'test_support.dart';

class HeldAssistance extends EngineProcess {
  HeldAssistance() : super(executable: runtimeNode, helper: runtimeHelper);
  Completer<void>? entered, release;
  String? heldPresentation;
  Completer<void>? presentationEntered, presentationRelease;
  final List<String> methods = [];
  final acquisitionSizes = <int>[];
  final acquisitionCarriesBytes = <bool>[];
  @override
  Future<Map<String, dynamic>> request(
    String method,
    Map<String, Object?> params, {
    String? requestId,
  }) async {
    methods.add(method);
    if (method == 'acquireSources') {
      acquisitionSizes.add((params['resources'] as List).length);
      acquisitionCarriesBytes.add(params.containsKey('exampleResources'));
    }
    if (method == 'analyse' && heldPresentation != null && requestId == heldPresentation) {
      presentationEntered!.complete();
      await presentationRelease!.future;
    }
    if (['assistSource', 'sourceFolds'].contains(method) && release != null) {
      entered!.complete();
      await release!.future;
    }
    final result = await super.request(method, params, requestId: requestId);
    return result;
  }
}

void main() {
  late Directory temp;
  late HeldAssistance engine;
  late BusyProject project;
  late DocumentBuffer buffer;
  late int caret;
  setUp(() async {
    temp = await Directory.systemTemp.createTemp('busyapi-assistance-');
    engine = HeldAssistance();
    const text =
        '{"openapi":"3.2.1","info":{"title":"Kept", § "version":"1"},"paths":{}}';
    caret = text.indexOf('§');
    final file = File('${temp.path}/root.json');
    await file.writeAsBytes([
      239,
      187,
      191,
      ...utf8.encode(text.replaceFirst('§', '')),
    ]);
    project = await BusyProject.open(file.path, engine);
    buffer = await project.buffer(project.roots.single.id);
    buffer.selection = SourceSelection(caret, caret);
  });
  tearDown(() async {
    project.close();
    await engine.close();
    await temp.delete(recursive: true);
  });
  test('folding an incomplete declaration sends only the selected syntax capture', () async {
    project.store.replace(buffer.id, '{\n  "info": {\n    "title": "Draft",\n    "description": "incomplete declaration"\n  },\n  "paths": {}\n}\n');
    engine.methods.clear();
    final captured = await project.sourceAssistance(buffer.id, buffer.id, const SourceSelection(0, 0)).run('folds');
    expect(engine.methods.where((method) => method != 'hello'), ['sourceFolds']);
    expect((captured.result['folds'] as List).any((fold) => fold['pointer'] == '/info'), true);
    expect(captured.current, true);
  });

  test('unchanged root captures are reused and another root invalidates independently', () async {
    final other = File('${temp.path}/other.yaml');
    await other.writeAsString('openapi: 3.2.1\ninfo: {title: Other, version: "1"}\npaths: {}\n');
    await File('${temp.path}/busyapi.yaml').writeAsString(
      'version: 1\nroots:\n  - {name: first, path: root.json}\n  - {name: second, path: other.yaml}\n');
    final multi = await BusyProject.open(temp.path, engine);
    addTearDown(multi.close);
    await multi.inspectObject(buffer.id, buffer.id, '/info');
    await multi.inspectObject(other.uri.toString(), other.uri.toString(), '/info');
    engine.methods.clear();
    final first = await multi.inspectObject(buffer.id, buffer.id, '/info');
    expect(first['value']['title'], 'Kept');
    expect(engine.methods, ['inspect']);
    final changed = Completer<void>();
    multi.onResourcesRefreshed = (_) { if (!changed.isCompleted) changed.complete(); };
    await other.writeAsString('openapi: 3.2.1\ninfo: {title: Changed, version: "1"}\npaths: {}\n');
    await changed.future.timeout(const Duration(seconds: 5));
    engine.methods.clear();
    await multi.inspectObject(buffer.id, buffer.id, '/info');
    expect(engine.methods, ['inspect']);
    final second = await multi.inspectObject(other.uri.toString(), other.uri.toString(), '/info');
    expect(second['value']['title'], 'Changed');
    expect(engine.methods.where((method) => method == 'analyse'), hasLength(1));
  });

  test('dependency acquisition does no presentation and external bytes do not add a discovery round', () async {
    final root = buffer.id;
    final one = File('${temp.path}/one.json'), two = File('${temp.path}/two.json'),
        payload = File('${temp.path}/payload.bin');
    await one.writeAsString('{"Node":{"\$ref":"two.json#/Node"}}');
    await two.writeAsString('{"Node":{"type":"string"}}');
    await payload.writeAsBytes([0, 255, 128, 0]);
    project.store.replace(root, jsonEncode({
      'openapi': '3.2.1', 'info': {'title': 'Acquire once', 'version': '1'}, 'paths': {},
      'components': {
        'schemas': {'Use': {r'$ref': 'one.json#/Node'}},
        'examples': {'Payload': {'externalValue': 'payload.bin'}},
      },
      'x-data': {r'$ref': 'literal-only.json', 'externalValue': 'literal-only.bin'},
    }));
    engine.methods.clear();engine.acquisitionSizes.clear();engine.acquisitionCarriesBytes.clear();
    final assisted = await project.assistSource(root, root, const SourceSelection(0, 0));
    expect(assisted.current, true);
    expect(engine.acquisitionSizes, [1, 2, 3]);
    expect(engine.acquisitionCarriesBytes, everyElement(false));
    expect(engine.methods.where((method) => method == 'analyse' || method == 'evaluateSchemas'), isEmpty);
    final reference = await project.referencePage(root, root, '/components/schemas/Use');
    expect(reference['references'].single['target']['resource'], one.uri.toString());
    expect(engine.methods.where((method) => method == 'analyse' || method == 'evaluateSchemas'), isEmpty);
    final inspected = await project.inspectObject(root, root, '/info');
    expect(inspected['value']['title'], 'Acquire once');
    expect((inspected['authoringContext']['inputs'] as List).any((input) => input['id'] == payload.uri.toString() && input['kind'] == 'external-example'), true);
    await project.inspectObject(root, root, '/components/schemas/Use');
    expect(engine.methods.where((method) => method == 'analyse'), hasLength(1));
    expect(engine.methods.where((method) => method == 'evaluateSchemas'), isEmpty);
    expect(engine.acquisitionSizes, [1, 2, 3]);
    expect(project.dependencies[root], containsAll([root, one.uri.toString(), two.uri.toString()]));
    expect(project.store.buffers.keys, [root]);
    expect(await payload.readAsBytes(), [0, 255, 128, 0]);
    engine.methods.clear();
    final checked = await project.check(root, schemaEvaluation: false);
    expect(identical(checked['authoringContext'], inspected['authoringContext']), true);
    expect(engine.methods.where((method) => method == 'analyse'), isEmpty);
    engine.methods.clear();
    final searched = await project.semanticSearch().run('Use', category: 'components');
    expect(searched.matches.any((match) => match['pointer'] == '/components/schemas/Use'), true);
    expect(engine.methods, contains('semanticSearch'));
    expect(engine.methods.where((method) => method == 'analyse' || method == 'evaluateSchemas'), isEmpty);
  });

  test('uncached presentation callers cancel independently and reuse only completed feedback', () async {
    engine.heldPresentation = 'capture-a-presentation';
    engine.presentationEntered = Completer();
    engine.presentationRelease = Completer();
    final first = project.check(buffer.id, schemaEvaluation: false, requestId: 'capture-a');
    final cancelled = expectLater(first,
        throwsA(isA<CoreFailure>().having((error) => error.code, 'code', 'cancelled')));
    await engine.presentationEntered!.future;
    final secondAcquired = Completer<void>();
    final second = project.check(buffer.id, schemaEvaluation: false, requestId: 'capture-b',
        onSnapshot: (_) => secondAcquired.complete());
    await secondAcquired.future;
    await engine.cancel('capture-a-presentation');
    engine.presentationRelease!.complete();
    await cancelled;
    final accepted = await second;
    expect(accepted['specification']['declaredVersion'], '3.2.1');
    expect(engine.methods.where((method) => method == 'analyse'), hasLength(2));
    final count = engine.methods.length;
    final reused = await project.check(buffer.id, schemaEvaluation: false);
    expect(identical(reused['authoringContext'], accepted['authoringContext']), true);
    expect(engine.methods.skip(count).where((method) => method == 'analyse'), isEmpty);
    expect(buffer.hasBom, true);
    expect(buffer.text, contains('"title":"Kept"'));
    expect(buffer.dirty, false);
  });

  test('reconciled disk changes mark captured feedback outdated', () async {
    final captured = await project.assistSource(buffer.id, buffer.id, buffer.selection);
    final changed = Completer<void>();
    project.onResourcesRefreshed = (_) { if (!changed.isCompleted) changed.complete(); };
    await File(buffer.path).writeAsString(buffer.text.replaceFirst('Kept', 'External'));
    await changed.future.timeout(const Duration(seconds: 5));
    expect(captured.current, false);
    expect(buffer.text, contains('External'));
    expect(buffer.dirty, false);
  });

  Future<SourceAssistance> capture() => project.assistSource(
    project.roots.single.id,
    buffer.id,
    buffer.selection,
  );
  for(final version in ['2.0','3.0.4','3.1.2','3.2.1'])test('$version Source reference completion saves and reopens an approved inline target through Core and CLI',() async {
    final swagger=version=='2.0',group=version=='2.0'?'/definitions':'/components/schemas';
    final schemas={'Use':{r'$ref':'#$group/Base'},'Base':{'type':'object','properties':{'child 雪':{'type':'integer'}}},'External':{r'$ref':'model.json'}};
    final text=jsonEncode({if(swagger)'swagger':version,if(!swagger)'openapi':version,
      'info':{'title':'Captured targets','version':'business'},'paths':{},if(swagger)'definitions':schemas,if(!swagger)'components':{'schemas':schemas}});
    await File('${temp.path}/model.json').writeAsString('{"type":"string"}');
    project.store.replace(buffer.id,text);final caret=text.indexOf('#$group/Base')+2;buffer.selection=SourceSelection(caret,caret);
    final result=await capture();
    final inline=result.completions.indexWhere((choice)=>choice['target']?['pointer']=='$group/Base/properties/child 雪');
    expect(inline,greaterThanOrEqualTo(0));
    expect(result.completions.any((choice)=>choice['target']?['resource']==File('${temp.path}/model.json').uri.toString()&&choice['target']?['pointer']==''),true);
    project.store.apply([result.completion(inline,buffer)],label:'Source captured schema reference');
    final accepted=buffer.text;project.store.undo();expect(buffer.text,text);project.store.redo();expect(buffer.text,accepted);
    await publishSources(project, [buffer]);
    final cold=await BusyProject.open(buffer.path,engine);
    try {
      final root=cold.roots.single.id;expect((await cold.check(root))['status'],'complete');
      final page=await cold.referencePage(root,root,'$group/Use',contextKind:'schema');
      expect(page['references'][0]['target']['pointer'],'$group/Base/properties/child 雪');
    }finally{cold.close();}
    final cli=await Process.run('$testBundle/busyapi',['check',buffer.path,'--json'],
      environment:const {'PATH':'','LANG':'C.UTF-8'},includeParentEnvironment:false);
    expect(cli.exitCode,0,reason:'${cli.stdout} ${cli.stderr}');
    final report=jsonDecode(cli.stdout as String) as Map;
    expect(report['status'],'complete');expect(report['complete'],true);
    expect(buffer.text,accepted);
  });
  test('Source role selection owns descendant grammar and cannot navigate literal reference-looking data',() async {
    const owner='/components/schemas/Owner/properties/Shared';
    final text=jsonEncode({'openapi':'3.2.1','info':{'title':'Descendants','version':'1'},'paths':{},'components':{
      'schemas':{'Owner':{'properties':{'Shared':{'schema':{'type':'string',r'$ref':'#/components/schemas/Leaf'}}}},'Leaf':{'type':'string'}},
      'headers':{'Use':{r'$ref':'#$owner'}},
    }});
    project.store.replace(buffer.id,text);final type=text.indexOf('"type":"string"')+'"type":'.length+2;
    buffer.selection=SourceSelection(type,type);
    final literal=await project.assistSource(project.roots.single.id,buffer.id,buffer.selection,contextPointer:owner,contextKind:'schema');
    expect(literal.result['help']['kind'],'data');expect(literal.completions,isEmpty);
    final header=await project.assistSource(project.roots.single.id,buffer.id,buffer.selection,contextPointer:owner,contextKind:'header');
    expect(header.result['help']['kind'],'schema');
    final choice=header.completions.indexWhere((choice)=>choice['label']=='boolean');expect(choice,greaterThanOrEqualTo(0));
    project.store.apply([header.completion(choice,buffer)],label:'Source Header schema type');
    expect(buffer.text,contains('"type":"boolean"'));project.store.undo();expect(buffer.text,text);
    final ref=text.indexOf('#/components/schemas/Leaf')+2;buffer.selection=SourceSelection(ref,ref);
    expect((await project.assistSource(project.roots.single.id,buffer.id,buffer.selection,action:'definition',contextPointer:owner,contextKind:'schema')).result['definition'],isNull);
    expect((await project.assistSource(project.roots.single.id,buffer.id,buffer.selection,action:'definition',contextPointer:owner,contextKind:'header')).result['definition']['pointer'],'/components/schemas/Leaf');
  });
  test('Source role choices share captured edits, history and stale guards', () async {
    const pointer = '/components/schemas/Owner/properties/Shared';
    final text = jsonEncode({
      'openapi': '3.2.1', 'info': {'title': 'Roles', 'version': '1'},
      'paths': <String, Object?>{},
      'components': {
        'schemas': {
          'Owner': {'properties': {'Shared': {'description': 'Kept', 'schema': {'type': 'string'}}}},
          'Use': {r'$ref': '#$pointer'},
        },
        'headers': {'Use': {r'$ref': '#$pointer'}},
      },
    }).replaceFirst('"type":"string"}}', '"type":"string"} }');
    project.store.replace(buffer.id, text);
    final at = text.indexOf('} }') + 2;
    buffer.selection = SourceSelection(at, at);
    final selected = await project.assistSource(project.roots.single.id,
        buffer.id, buffer.selection, contextPointer: pointer, contextKind: 'header');
    expect(selected.result['contextKind'], 'header');
    final index = selected.completions.indexWhere((choice) => choice['label'] == 'required = true');
    expect(index, greaterThanOrEqualTo(0));
    project.store.apply([selected.completion(index, buffer)], label: 'Source Header required');
    expect(buffer.text, contains('"required": true'));
    expect(selected.current, false);
    project.store.undo();expect(buffer.text, text);
    project.store.redo();expect(buffer.text, contains('"required": true'));
    await expectLater(project.assistSource(project.roots.single.id,
        buffer.id, buffer.selection, contextPointer: '/info', contextKind: 'header'),
        throwsA(isA<CoreFailure>().having((error) => error.code, 'code', 'assist.context.stale')));
  });
  test(
    'assistance snapshot collection notifies clean physical reloads',
    () async {
      final refreshed = <String>[];
      await File(buffer.path)
          .writeAsString(buffer.text.replaceFirst('Kept', 'Reloaded'));
      final captured = await project
          .sourceAssistance(
            project.roots.single.id,
            buffer.id,
            const SourceSelection(0, 0),
            onResourceRefreshed: refreshed.add,
          )
          .run('folds');
      expect(refreshed, [buffer.id]);
      expect(buffer.text, contains('Reloaded'));
      expect(buffer.dirty, false);
      expect(captured.current, true);
    },
  );
  test('fold metadata rejects a newer generation and cannot become an empty success on cancellation', () async {
    for (final cancel in [false, true]) {
      engine.entered = Completer();
      engine.release = Completer();
      final job = project.sourceAssistance(
        project.roots.single.id,
        buffer.id,
        const SourceSelection(0, 0),
      );
      final pending = job.run('folds');
      await engine.entered!.future;
      if (cancel) {
        await job.cancel();
      } else {
        project.store.replace(buffer.id, '${buffer.text}\n');
      }
      engine.release!.complete();
      await expectLater(
        pending,
        throwsA(
          isA<CoreFailure>().having(
            (e) => e.code,
            'code',
            cancel ? 'cancelled' : 'assist.stale',
          ),
        ),
      );
      engine.release = null;
    }
  });
  test('folding can inspect an approved fragment without creating an editable buffer', () async {
    final file = File('${temp.path}/model.json');
    await file.writeAsString('{\n  "Model": {\n    "type": "string"\n  }\n}\n');
    project.store.replace(
      buffer.id,
      jsonEncode({
        'openapi': '3.2.1',
        'info': {'title': 'Fragment', 'version': '1'},
        'paths': {},
        'components': {
          'schemas': {
            'Model': {r'$ref': 'model.json#/Model'},
          },
        },
      }),
    );
    final result = await project
        .sourceAssistance(
          project.roots.single.id,
          file.uri.toString(),
          const SourceSelection(0, 0),
        )
        .run('folds');
    expect(
      (result.result['folds'] as List).any((f) => f['pointer'] == '/Model'),
      true,
    );
    expect(project.store.buffers.containsKey(file.uri.toString()), false);
  });
  test('bounded folding captures the physical generation without changing bytes or history', () async {
    final text = const JsonEncoder.withIndent('  ').convert({
      'openapi': '3.2.1',
      'info': {'title': 'Fold', 'version': '1'},
      'paths': {},
      'components': {
        'schemas': {
          'Model': {
            'type': 'object',
            'properties': {
              for (var i = 0; i < 300; i++) 'field$i': {'type': 'string'},
            },
          },
        },
      },
    });
    project.store.replace(buffer.id, text);
    final before = buffer.bytes();
    final captured = await project
        .sourceAssistance(
          project.roots.single.id,
          buffer.id,
          const SourceSelection(0, 0),
        )
        .run('folds', viewport: SourceRange(0, text.indexOf('field0')));
    final folds = captured.result['folds'] as List;
    expect(folds.any((f) => f['pointer'] == '/components/schemas/Model'), true);
    expect(
      folds.any((f) => (f['pointer'] as String).endsWith('/field299')),
      false,
    );
    expect(captured.current, true);
    expect(buffer.bytes(), before);
    project.store.undo();
    expect(captured.current, false);
    expect(buffer.text, contains('"title":"Kept"'));
  });
  test('acceptance uses one located source transaction and preserves BOM and saved bytes', () async {
    final before = buffer.bytes(), assistance = await capture();
    final index = assistance.completions.indexWhere(
      (c) => c['label'] == 'summary',
    );
    expect(index, greaterThanOrEqualTo(0));
    final edit = assistance.completion(index, buffer);
    expect(edit.start, caret);
    expect(edit.end, caret);
    project.store.apply([edit], label: 'Completion');
    expect(jsonDecode(buffer.text)['info']['summary'], '');
    expect(buffer.hasBom, true);
    final accepted = buffer.bytes();
    project.store.undo();
    expect(buffer.bytes(), before);
    project.store.redo();
    expect(buffer.bytes(), accepted);
    await publishSources(project, [buffer]);
    expect(await File(buffer.path).readAsBytes(), accepted);
  });
  for (final version in ['2.0', '3.0.4', '3.1.2', '3.2.1']) {
    test('Source $version scalar schema occurrences share captured forms and reject stale edits', () async {
      final swagger = version == '2.0';
      final modern = version.startsWith('3.1.') || version.startsWith('3.2.');
      for (final member in ['"properties":{"child":null}', '"allOf":[null]']) {
        final source = '{"${swagger ? 'swagger' : 'openapi'}":"$version",'
            '"info":{"title":"Kept","version":"unrelated"},"paths":{},'
            '${swagger ? '"definitions"' : '"components":{"schemas"'}:'
            '{"Value":{$member}}${swagger ? '' : '}'},"x-number":9007199254740993.00}';
        project.store.replace(buffer.id, source);
        caret = source.indexOf('null') + 1;
        buffer.selection = SourceSelection(caret, caret);
        final assistance = await capture();
        expect(assistance.completions.map((entry) => entry['label']), modern ? ['{}', 'true', 'false'] : ['{}']);
        final selected = modern ? 'false' : '{}';
        final choice = assistance.completions.indexWhere((entry) => entry['label'] == selected);
        final edit = assistance.completion(choice, buffer);
        project.store.apply([edit], label: 'Schema occurrence');
        expect(buffer.text, source.replaceFirst('null', selected));
        expect((await project.check(project.roots.single.id))['status'], 'complete');
        expect(() => assistance.completion(choice, buffer),
            throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'assist.stale')));
        project.store.undo();
        expect(buffer.text, source);
        expect(buffer.hasBom, true);
      }
    });
    test('Source schema forms $version apply, undo, save and reopen through Core', () async {
      final swagger = version == '2.0';
      final source = '{"${swagger ? 'swagger' : 'openapi'}":"$version",'
          '"info":{"title":"Kept","version":"unrelated"},"paths":{},'
          '${swagger ? '"definitions"' : '"components":{"schemas"'}:'
          '{"Value":{"additionalProperties":null}}${swagger ? '' : '}'},'
          '"x-literal":{"number":9007199254740993,"ref":"literal"}}';
      project.store.replace(buffer.id, source);
      caret = source.indexOf('null') + 2;
      buffer.selection = SourceSelection(caret, caret);
      final assistance = await capture();
      expect(assistance.completions.map((c) => c['label']), ['{}', 'true', 'false']);
      final choice = assistance.completions.indexWhere((c) => c['label'] == 'false');
      project.store.apply([assistance.completion(choice, buffer)], label: 'Schema completion');
      final changed = buffer.text;
      expect(changed, source.replaceFirst('null', 'false'));
      expect(buffer.hasBom, true);
      project.store.undo();
      expect(buffer.text, source);
      project.store.redo();
      expect(buffer.text, changed);
      expect((await project.check(project.roots.single.id))['status'], 'complete');
      await publishSources(project, [buffer]);
      final reopened = await BusyProject.open(buffer.path, engine);
      try {
        final saved = await reopened.buffer(reopened.roots.single.id);
        expect(saved.text, changed);
        expect(saved.hasBom, true);
        expect((await reopened.check(reopened.roots.single.id))['status'], 'complete');
      } finally {
        reopened.close();
      }
    });
  }
  test(
    'a moved caret or newer source cannot receive the captured suggestion',
    () async {
      final assistance = await capture(), before = buffer.text;
      buffer.selection = SourceSelection(caret + 1, caret + 1);
      expect(
        () => assistance.completion(0, buffer),
        throwsA(
          isA<CoreFailure>().having((e) => e.code, 'code', 'assist.stale'),
        ),
      );
      expect(buffer.text, before);
      buffer.selection = SourceSelection(caret, caret);
      project.store.replace(buffer.id, '${buffer.text}\n');
      expect(
        () => assistance.completion(0, buffer),
        throwsA(
          isA<CoreFailure>().having((e) => e.code, 'code', 'assist.stale'),
        ),
      );
    },
  );
  test('a half-typed key can be completed without disabling manual invalid-source editing', () async {
    final invalid = buffer.text.replaceFirst(
      '"title":"Kept", ',
      '"title":"Kept", "summ',
    );
    project.store.replace(buffer.id, invalid);
    caret = invalid.indexOf('"summ') + 5;
    buffer.selection = SourceSelection(caret, caret);
    final checked = await project.check(project.roots.single.id);
    expect(checked['status'], 'invalid');
    final assistance = await capture();
    final choice = assistance.completions.indexWhere(
      (c) => c['label'] == 'summary',
    );
    expect(choice, greaterThanOrEqualTo(0));
    project.store.apply([
      assistance.completion(choice, buffer),
    ], label: 'Completion');
    expect(jsonDecode(buffer.text)['info']['summary'], '');
    project.store.undo();
    expect(buffer.text, invalid);
    expect(buffer.hasBom, true);
  });
  test('an approval change remains stale even when another check populates the new cache', () async {
    engine.entered = Completer();
    engine.release = Completer();
    final pending = capture();
    await engine.entered!.future;
    await project.approveResource('https://contracts.test/root', buffer.id);
    await project.check(project.roots.single.id);
    engine.release!.complete();
    await expectLater(
      pending,
      throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'assist.stale')),
    );
  });
  test(
    'cancellation before dispatch cannot become an empty successful response',
    () async {
      await project.check(project.roots.single.id);
      engine.entered = Completer();
      engine.release = Completer();
      final job = project.sourceAssistance(
        project.roots.single.id,
        buffer.id,
        buffer.selection,
      );
      final pending = job.run('completion');
      await engine.entered!.future;
      await job.cancel();
      engine.release!.complete();
      await expectLater(
        pending,
        throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'cancelled')),
      );
      engine.release = null;
      expect((await capture()).completions, isNotEmpty);
    },
  );
}
