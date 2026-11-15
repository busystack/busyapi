import 'dart:convert';
import 'dart:io';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:test/test.dart';

import 'test_support.dart';

class _PreparationEngine extends EngineProcess {
  _PreparationEngine() : super(executable: runtimeNode, helper: runtimeHelper);
  final calls = <(String, int)>[];
  Map<String, dynamic>? lastPreparation;
  void Function(Map<String, dynamic>)? alterPreparation;
  @override
  Future<Map<String, dynamic>> request(
    String method,
    Map<String, Object?> params, {
    String? requestId,
  }) async {
    calls.add((method, utf8.encode(jsonEncode(params)).length));
    final result = await super.request(method, params, requestId: requestId);
    if (method == 'requestInputPreparation') {
      lastPreparation = result;
      alterPreparation?.call(result);
    }
    return result;
  }
}

void main() {
  test('Preview and repeated Send share one immutable secret-free input preparation', () async {
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-preparation-',
    );
    addTearDown(() => directory.delete(recursive: true));
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final seen = <(String?, String, List<int>)>[];
    server.listen((request) async {
      seen.add((
        request.headers.value('x-key'),
        request.uri.query,
        await request.fold<List<int>>(
          [],
          (bytes, chunk) => bytes..addAll(chunk),
        ),
      ));
      request.response.statusCode = 204;
      await request.response.close();
    });
    final source = File('${directory.path}/api.json');
    await source.writeAsString(
      jsonEncode({
        'openapi': '3.2.1',
        'info': {'title': 'Prepared', 'version': '1'},
        'servers': [
          {'url': 'http://127.0.0.1:${server.port}'},
        ],
        'components': {
          'securitySchemes': {
            'key': {'type': 'apiKey', 'in': 'header', 'name': 'X-Key'},
          },
        },
        'paths': {
          '/p': {
            'post': {
              'security': [
                {'key': <String>[]},
              ],
              'parameters': [
                {
                  'name': 'n',
                  'in': 'query',
                  'content': {
                    'application/json': {
                      'schema': {'type': 'number'},
                    },
                  },
                },
              ],
              'requestBody': {
                'content': {
                  'application/x-www-form-urlencoded': {
                    'encoding': {
                      'word': {'contentType': 'text/plain; charset=iso-8859-1'},
                    },
                    'schema': {
                      'type': 'object',
                      'properties': {
                        'name': {'type': 'string'},
                        'word': {'type': 'string'},
                      },
                    },
                  },
                },
              },
              'responses': {
                '204': {'description': 'Empty'},
              },
            },
          },
        },
      }),
    );
    await File('${directory.path}/busyapi.yaml').writeAsString(
      'version: 1\nroots: [{name: api, path: api.json}]\nenvironments: {local: {authentication: {alternative: 0, schemes: {key: {secretRef: 123e4567-e89b-42d3-a456-426614174000}}}}}\n',
    );
    final engine = _PreparationEngine();
    addTearDown(engine.close);
    final project = await BusyProject.open(directory.path, engine);
    addTearDown(project.close);
    final plan = await project.prepareRequest(
      source.uri.toString(),
      resource: source.uri.toString(),
      pointer: '/paths/~1p/post',
    );
    addTearDown(plan.close);
    final parameters = {
      OperationRequestDraft.parameterKey('query', 'n'): const RequestValue.json(
        '9007199254740993.00',
      ),
    };
    final fields = [
      const RequestFormField('name', 'a+b &雪'),
      const RequestFormField('word', 'café'),
    ];
    final draft = OperationRequestDraft(
      planIdentity: plan.identity,
      environment: 'local',
      securityAlternative: 0,
      parameters: parameters,
      body: RequestBodyDraft.form(fields),
    );
    engine.calls.clear();
    const builder = ContractRequestBuilder();
    final inputs = await builder.prepareInputs(plan, draft);
    addTearDown(inputs.close);
    expect(
      engine.calls.where((call) => call.$1 == 'requestInputPreparation'),
      hasLength(1),
    );
    expect(
      engine.calls.where(
        (call) => [
          'requestFormBytes',
          'requestFormDataValues',
          'requestFormMediaTypes',
          'requestMultipartEncoding',
          'requestMediaBytes',
          'requestParameterValues',
          'requestContentParameters',
        ].contains(call.$1),
      ),
      isEmpty,
    );
    final packet = engine.lastPreparation!;
    (packet['body'] as Map)['base64'] = 'AA==';
    (packet['structured'] as Map)[parameters.keys.single] = 0;
    fields.add(const RequestFormField('name', 'later'));
    parameters[OperationRequestDraft.parameterKey('query', 'n')] =
        const RequestValue.json('0');
    expect(() => inputs.draft.parameters.clear(), throwsUnsupportedError);
    expect(() => inputs.draft.body.fields.clear(), throwsUnsupportedError);
    var secretReads = 0;
    final preview = await builder.build(
      plan,
      inputs.draft,
      preparation: inputs,
      previewOnly: true,
      resolveSecret: (_) async {
        ++secretReads;
        return 'should-not-resolve';
      },
    );
    final previewChunk = await preview.body!.open().first;
    expect(() => previewChunk[0] = 0, throwsUnsupportedError);
    final bytes = await preview.body!.open().fold<List<int>>(
      [],
      (all, chunk) => all..addAll(chunk),
    );
    await preview.body!.close();
    expect(secretReads, 0);
    expect(utf8.decode(bytes), 'name=a%2Bb+%26%E9%9B%AA&word=caf%E9');
    final runIds = <String>{preview.runId};
    for (final secret in ['first-secret', 'second-secret']) {
      final result = await const ContractRequestExecutor().execute(
        plan,
        inputs.draft,
        preparation: inputs,
        resolveSecret: (_) async {
          ++secretReads;
          return secret;
        },
      );
      try {
        expect(
          result.conforming,
          isTrue,
          reason: '${result.outgoing.findings}',
        );
        runIds.add(result.request.runId);
      } finally {
        await result.close();
      }
    }
    expect(secretReads, 2);
    expect(runIds, hasLength(3));
    expect(seen.map((value) => value.$1), ['first-secret', 'second-secret']);
    for (final value in seen) {
      expect(value.$2, contains('9007199254740993.00'));
      expect(value.$3, bytes);
    }
    expect(
      engine.calls.where((call) => call.$1 == 'requestInputPreparation'),
      hasLength(1),
    );
    final sibling = await project.prepareRequest(
      source.uri.toString(),
      resource: source.uri.toString(),
      pointer: '/paths/~1p/post',
    );
    addTearDown(sibling.close);
    expect(sibling.identity, plan.identity);
    final parallel = await Future.wait([
      builder.prepareInputs(plan, inputs.draft),
      builder.prepareInputs(sibling, inputs.draft),
    ]);
    for (final prepared in parallel) {
      await prepared.close();
    }
  });

  test('malformed batch captures fail before materialization without secondary RPCs', () async {
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-preparation-protocol-',
    );
    addTearDown(() => directory.delete(recursive: true));
    final source = File('${directory.path}/api.json');
    await source.writeAsString(
      jsonEncode({
        'openapi': '3.2.1',
        'info': {'title': 'Packets', 'version': '1'},
        'servers': [
          {'url': 'http://127.0.0.1:1'},
        ],
        'paths': {
          '/p': {
            'post': {
              'parameters': [
                {
                  'name': 'n',
                  'in': 'query',
                  'content': {
                    'application/json': {
                      'schema': {'type': 'number'},
                    },
                  },
                },
              ],
              'requestBody': {
                'content': {
                  'application/x-www-form-urlencoded': {
                    'schema': {
                      'type': 'object',
                      'properties': {
                        'n': {'type': 'number'},
                      },
                    },
                  },
                  'application/json': {
                    'schema': {
                      'type': 'object',
                      'properties': {
                        'n': {'type': 'number'},
                      },
                    },
                  },
                  'multipart/form-data': {
                    'schema': {
                      'type': 'object',
                      'properties': {
                        'n': {'type': 'number'},
                      },
                    },
                  },
                },
              },
              'responses': {
                '204': {'description': 'Empty'},
              },
            },
          },
        },
      }),
    );
    final engine = _PreparationEngine();
    addTearDown(engine.close);
    final project = await BusyProject.open(source.path, engine);
    addTearDown(project.close);
    final plan = await project.prepareRequest(
      source.uri.toString(),
      resource: source.uri.toString(),
      pointer: '/paths/~1p/post',
    );
    addTearDown(plan.close);
    final input = '{"n":9007199254740993.00}';
    final parameters = {
      OperationRequestDraft.parameterKey('query', 'n'): const RequestValue.json(
        '9007199254740993.00',
      ),
    };
    for (final (name, text) in [
      ('n', 'not JSON'),
      ('n', '{"duplicate":1,"duplicate":2}'),
      ('unknown', 'not JSON'),
    ]) {
      await expectLater(
        const ContractRequestBuilder().prepareInputs(
          plan,
          OperationRequestDraft(
            planIdentity: plan.identity,
            parameters: {
              OperationRequestDraft.parameterKey('query', name):
                  RequestValue.json(text),
            },
          ),
        ),
        throwsA(
          isA<CoreFailure>().having(
            (failure) => failure.code,
            'code',
            matches(RegExp('syntax|duplicate')),
          ),
        ),
        reason: '$name: $text',
      );
    }
    for (final fault in [
      'parameters',
      'body',
      'form-bytes',
      'form-length',
      'parameter-value',
      'parameter-bytes',
      'media-bytes',
      'media-payload',
      'tree-index',
      'tree-bytes',
      'tree-shape',
    ]) {
      final modeled = fault.startsWith('media-');
      engine.alterPreparation = (packet) {
        switch (fault) {
          case 'parameters':
            packet.remove('parameters');
          case 'body':
            packet.remove('body');
          case 'form-bytes':
            (packet['body'] as Map)['base64'] = 'AA==';
          case 'form-length':
            (packet['body'] as Map)['byteLength'] = -1;
          case 'parameter-value':
            packet['parameters'][parameters.keys.single]['value'] = 7;
          case 'parameter-bytes':
            packet['parameters'][parameters.keys.single]['base64'] = 'bad!';
          case 'media-bytes':
            (packet['body'] as Map)['byteLength'] = -1;
          case 'media-payload':
            (packet['body'] as Map)['base64'] = 3;
          case 'tree-index':
            final part = packet['body']['tree']['parts'][0] as Map;
            part.remove('bytes');
            part.remove('text');
            part['file'] = 0;
          case 'tree-bytes':
            packet['body']['tree']['parts'][0]['bytes'] = 'AA';
          case 'tree-shape':
            packet['body']['tree']['parts'] = 'wrong';
        }
      };
      engine.calls.clear();
      await expectLater(
        const ContractRequestBuilder().prepareInputs(
          plan,
          OperationRequestDraft(
            planIdentity: plan.identity,
            parameters: parameters,
            body: fault.startsWith('tree-')
                ? RequestBodyDraft.multipartValue(json: input)
                : modeled
                ? RequestBodyDraft.modeled(
                    mediaType: 'application/json',
                    json: input,
                  )
                : RequestBodyDraft.formValue(json: input),
          ),
        ),
        throwsA(
          isA<CoreFailure>().having(
            (failure) => failure.code,
            'code',
            fault == 'tree-bytes' || fault == 'tree-shape'
                ? 'request.multipart.protocol'
                : 'request.preparation.protocol',
          ),
        ),
        reason: fault,
      );
      expect(engine.calls.map((call) => call.$1), [
        'requestInputPreparation',
      ], reason: fault);
    }
  });

  test('Swagger multipart batch preserves exact wire and rejects malformed legacy projections', () async {
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-preparation-multipart-',
    );
    addTearDown(() => directory.delete(recursive: true));
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final seen = <List<int>>[];
    server.listen((request) async {
      seen.add(
        await request.fold<List<int>>([], (all, chunk) => all..addAll(chunk)),
      );
      request.response.statusCode = 204;
      await request.response.close();
    });
    final source = File('${directory.path}/api.json');
    await source.writeAsString(
      jsonEncode({
        'swagger': '2.0',
        'info': {'title': 'Legacy multipart', 'version': '1'},
        'schemes': ['http'],
        'host': '127.0.0.1:${server.port}',
        'paths': {
          '/p': {
            'post': {
              'consumes': ['multipart/form-data'],
              'parameters': [
                {'name': 'n', 'in': 'formData', 'type': 'number'},
                {'name': 'asset', 'in': 'formData', 'type': 'file'},
              ],
              'responses': {
                '204': {'description': 'Empty'},
              },
            },
          },
        },
      }),
    );
    final upload = File('${directory.path}/asset.bin'), bytes = [0, 255, 65];
    await upload.writeAsBytes(bytes);
    final engine = _PreparationEngine();
    addTearDown(engine.close);
    final project = await BusyProject.open(source.path, engine);
    addTearDown(project.close);
    final plan = await project.prepareRequest(
      source.uri.toString(),
      resource: source.uri.toString(),
      pointer: '/paths/~1p/post',
    );
    addTearDown(plan.close);
    final draft = OperationRequestDraft(
      planIdentity: plan.identity,
      body: RequestBodyDraft.multipartValue(
        json: '{"n":9007199254740993.00}',
        files: [MultipartFileValue(name: 'asset', path: upload.path)],
      ),
    );
    const builder = ContractRequestBuilder();
    engine.calls.clear();
    final inputs = await builder.prepareInputs(plan, draft);
    addTearDown(inputs.close);
    final packet = engine.lastPreparation!;
    ((packet['body'] as Map)['transfers'] as Map).clear();
    ((packet['body'] as Map)['files'] as List).clear();
    await inputs.materializeBody();
    final preview = await builder.build(
      plan,
      inputs.draft,
      preparation: inputs,
      previewOnly: true,
      resolveSecret: (_) async => null,
    );
    final expected = await preview.body!.open().fold<List<int>>(
      [],
      (all, chunk) => all..addAll(chunk),
    );
    await preview.body!.close();
    final response = await const ContractRequestExecutor().execute(
      plan,
      inputs.draft,
      preparation: inputs,
      resolveSecret: (_) async => null,
    );
    try {
      expect(
        response.conforming,
        true,
        reason: '${response.outgoing.findings}',
      );
      expect(seen.single, expected);
      expect(latin1.decode(seen.single), contains('9007199254740993.00'));
      expect(
        latin1.decode(seen.single).split(latin1.decode(bytes)).length - 1,
        1,
      );
    } finally {
      await response.close();
    }
    expect(
      engine.calls.where((call) => call.$1 == 'requestInputPreparation'),
      hasLength(1),
    );
    for (final fault in ['data', 'media', 'transfer', 'file-shape', 'header']) {
      engine.alterPreparation = (packet) {
        final body = packet['body'] as Map;
        switch (fault) {
          case 'data':
            ((body['data'] as Map)['fields'] as List).first['value'] = '0';
          case 'media':
            (body['files'] as List).clear();
          case 'transfer':
            (body['transfers'] as Map)['asset'] = null;
          case 'file-shape':
            (body['transfers'] as Map)['asset']['fileArray'] = 'array';
          case 'header':
            (body['transfers'] as Map)['asset']['headers'] = [
              {'name': 7, 'value': 'bad'},
            ];
        }
      };
      engine.calls.clear();
      await expectLater(
        builder.prepareInputs(plan, draft),
        throwsA(
          isA<CoreFailure>().having(
            (failure) => failure.code,
            'code',
            fault == 'data'
                ? 'request.form.protocol'
                : fault == 'media'
                ? 'request.preparation.protocol'
                : 'request.multipart.protocol',
          ),
        ),
        reason: fault,
      );
      expect(engine.calls.map((call) => call.$1), [
        'requestInputPreparation',
      ], reason: fault);
      expect(seen, hasLength(1));
    }
  });

  test('unchanged draft reacquires changed selected file bytes and keeps existing preview leases exact', () async {
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-prepared-file-',
    );
    addTearDown(() => directory.delete(recursive: true));
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    final seen = <List<int>>[];
    server.listen((request) async {
      seen.add(
        await request.fold<List<int>>([], (all, chunk) => all..addAll(chunk)),
      );
      request.response.statusCode = 204;
      await request.response.close();
    });
    final source = File('${directory.path}/api.json');
    await source.writeAsString(
      jsonEncode({
        'openapi': '3.0.4',
        'info': {'title': 'Files', 'version': '1'},
        'servers': [
          {'url': 'http://127.0.0.1:${server.port}'},
        ],
        'paths': {
          '/p': {
            'post': {
              'requestBody': {
                'content': {
                  'application/octet-stream': {
                    'schema': {
                      'type': 'string',
                      'format': 'binary',
                      'minLength': 3,
                      'maxLength': 3,
                    },
                  },
                },
              },
              'responses': {
                '204': {'description': 'Empty'},
              },
            },
          },
        },
      }),
    );
    final file = File('${directory.path}/body.bin');
    await file.writeAsBytes([65, 66, 67]);
    final modified = await file.lastModified();
    final engine = _PreparationEngine();
    addTearDown(engine.close);
    final project = await BusyProject.open(source.path, engine);
    addTearDown(project.close);
    final plan = await project.prepareRequest(
      source.uri.toString(),
      resource: source.uri.toString(),
      pointer: '/paths/~1p/post',
    );
    addTearDown(plan.close);
    const builder = ContractRequestBuilder();
    final inputs = await builder.prepareInputs(
      plan,
      OperationRequestDraft(
        planIdentity: plan.identity,
        body: RequestBodyDraft.binaryFile(
          mediaType: 'application/octet-stream',
          file: file.path,
        ),
      ),
      materializeBody: true,
    );
    addTearDown(inputs.close);
    final preview = await builder.build(
      plan,
      inputs.draft,
      preparation: inputs,
      previewOnly: true,
      resolveSecret: (_) async => null,
    );
    await file.writeAsBytes([88, 89, 90]);
    await file.setLastModified(modified);
    final result = await const ContractRequestExecutor().execute(
      plan,
      inputs.draft,
      preparation: inputs,
      resolveSecret: (_) async => null,
    );
    try {
      expect(result.conforming, isTrue, reason: '${result.outgoing.findings}');
      expect(seen.single, [88, 89, 90]);
    } finally {
      await result.close();
    }
    await inputs.close();
    expect(
      await preview.body!.open().fold<List<int>>(
        [],
        (all, chunk) => all..addAll(chunk),
      ),
      [65, 66, 67],
    );
    await preview.body!.close();
  });
}
