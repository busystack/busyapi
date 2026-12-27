import 'dart:io';
import 'dart:convert';

import 'migration_named_multipart_review_fixture.dart';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/app/busyapi_design.dart';
import 'package:busyapi/src/comparison/review_comparison.dart';
import 'package:busyapi/src/workspace/migration_review.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  namedMultipartReviewRegressions();
  setUp(() {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
      const MethodChannel('yaru_window'),
      (call) async => call.method == 'state'
          ? {'active': true, 'visible': true, 'closable': true}
          : null,
    );
    messenger.setMockMethodCallHandler(
      const MethodChannel('yaru_window/events'),
      (_) async => null,
    );
  });
  tearDown(() {
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    for (final name in ['yaru_window', 'yaru_window/events']) {
      messenger.setMockMethodCallHandler(MethodChannel(name), null);
    }
  });
  for (final (
        stale,
        ignoredBody,
        formVersion,
        coordinatedVersion,
        secondaryVersion,
      )
      in [
        (false, false, null, null, null),
        (true, false, null, null, null),
        (true, false, null, '3.0.4', null),
        (true, false, null, '2.0', null),
        (false, true, null, null, null),
        (false, true, '3.0.4', null, null),
        for (final version in ['3.0.0', '3.0.4', '3.1.2', '3.2.1'])
          (false, false, version, null, null),
        for (final version in ['2.0', '3.0.4', '3.1.2', '3.2.1'])
          (false, false, null, version, null),
        (false, false, null, '3.1.2', '3.2.1'),
        (false, false, null, '3.2.1', '3.1.2'),
      ]) {
    testWidgets(
      'native migration ${coordinatedVersion == null ? formVersion ?? 'general' : 'coordinated $coordinatedVersion + ${secondaryVersion ?? coordinatedVersion}'} reviews captured changes and ${stale
          ? 'rejects stale source'
          : ignoredBody
          ? 'requires an ignored-body decision'
          : 'publishes a separate copy'}',
      (tester) async {
        tester.view.physicalSize = const Size(1400, 1200);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final temp = Directory.systemTemp.createTempSync(
              'busyapi-migration-widget-',
            ),
            file = File('${temp.path}/api.yaml');
        const base =
            '# Keep\nopenapi: 3.0.4\ninfo: {title: Original, version: "1", description: "[Guide](/guide)"}\npaths: {}\ncomponents: {schemas: {Value: {type: string, nullable: true}}}\n';
        final sourceVersion = coordinatedVersion ?? formVersion ?? '3.0.4';
        final sharedVersion = secondaryVersion ?? sourceVersion;
        final targetVersion = formVersion == null ? '3.2.1' : '2.0';
        final swagger = sourceVersion == '2.0';
        final sharedBinary =
            coordinatedVersion?.startsWith('3.0.') == true &&
            sharedVersion.startsWith('3.0.');
        final binaryConsumers = coordinatedVersion != null && !swagger;
        final coordinated = coordinatedVersion == null
            ? null
            : {
                if (swagger)
                  'swagger': sourceVersion
                else
                  'openapi': sourceVersion,
                'info': {
                  'title': 'Original',
                  'version': '1',
                  'description': '[Guide](/guide)',
                },
                if (swagger) ...{
                  'host': 'a.example.invalid',
                  'schemes': ['https'],
                  'consumes': ['application/json'],
                  'produces': ['application/vnd.reply-a+json'],
                } else
                  'servers': [
                    {'url': 'https://a.example.invalid'},
                  ],
                'paths': {
                  if (swagger)
                    '/context': {r'$ref': 'shared.yaml#/paths/~1other'},
                  if (swagger)
                    '/download': {
                      'get': {
                        'produces': ['application/octet-stream', 'image/png'],
                        'responses': {
                          '200': {
                            'description': 'R2 file response',
                            'schema': {'type': 'file'},
                          },
                        },
                      },
                    },
                  if (binaryConsumers)
                    '/encoded': {
                      'get': {
                        'responses': {
                          '200': {
                            'description': 'R2 encoded whole body',
                            'content': {
                              'application/octet-stream': {
                                'schema': {
                                  'type': 'string',
                                  if (sourceVersion.startsWith('3.0.'))
                                    'format': 'byte'
                                  else
                                    'contentEncoding': 'base64',
                                  'minLength': 4,
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  if (binaryConsumers)
                    '/literal': {
                      'get': {
                        'responses': {
                          '200': {
                            'description': 'Literal and JSON',
                            'content': {
                              'multipart/form-data': {
                                'schema': {
                                  r'$ref':
                                      'shared.yaml#/components/schemas/Literal',
                                },
                                'encoding': {
                                  'payload': {
                                    'contentType': 'application/octet-stream',
                                  },
                                },
                              },
                              'application/json': {
                                'schema': {
                                  r'$ref':
                                      'shared.yaml#/components/schemas/Literal',
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  if (binaryConsumers)
                    '/bytes': {
                      'get': {
                        'responses': {
                          '200': {
                            'description': 'Binary and JSON',
                            'content': {
                              'application/octet-stream': {
                                'schema': {
                                  r'$ref':
                                      'shared.yaml#/components/schemas/Binary',
                                },
                              },
                              'application/json': {
                                'schema': {
                                  r'$ref':
                                      'shared.yaml#/components/schemas/Binary',
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  '/items': {
                    'get': {
                      'responses': {
                        '200': {
                          'description': 'Value',
                          if (swagger)
                            'schema': {
                              r'$ref': 'shared.yaml#/definitions/Value',
                            }
                          else
                            'content': {
                              'application/json': {
                                'schema': {
                                  r'$ref':
                                      'shared.yaml#/components/schemas/Value',
                                },
                              },
                            },
                        },
                      },
                    },
                  },
                },
              };
        final shared = File('${temp.path}/shared.yaml');
        final sharedOriginal = coordinatedVersion == null
            ? ''
            : '# Keep shared source 雪\r\n${jsonEncode({
                if (swagger) 'swagger': sharedVersion else 'openapi': sharedVersion,
                'info': {'title': 'Shared', 'version': '1', 'description': '[Guide](/guide)'},
                if (swagger) ...{
                  'host': 'b.example.invalid',
                  'schemes': ['https'],
                  'consumes': ['application/vnd.request-b+json'],
                  'produces': ['application/json'],
                } else 'servers': [
                    {'url': 'https://b.example.invalid'},
                  ],
                'paths': {
                  '/other': {
                    if (swagger) 'post': {
                        'operationId': 'sharedOperation',
                        'parameters': [
                          {
                            'name': 'payload',
                            'in': 'body',
                            'required': true,
                            'schema': {'type': 'integer'},
                          },
                        ],
                        'responses': {
                          '200': {
                            'description': 'Shared media response',
                            'schema': {'type': 'integer'},
                          },
                        },
                      },
                    'get': {
                      'responses': {
                        '204': {'description': 'None'},
                      },
                    },
                  },
                },
                if (swagger) 'definitions': {
                    'Value': {'type': 'integer'},
                  } else 'components': {
                    'schemas': {
                      'Value': {'type': 'integer'},
                      if (binaryConsumers) 'Empty': {
                          'type': 'string',
                          'format': 'binary',
                          'enum': ['', 'discarded'],
                          'maxLength': 0,
                          'pattern': r'^$',
                        },
                      if (binaryConsumers) 'Literal': {
                          'type': 'object',
                          'required': ['payload'],
                          'properties': {
                            'payload': {r'$ref': '#/components/schemas/Empty'},
                          },
                          'enum': [
                            {'payload': ''},
                          ],
                        },
                      if (binaryConsumers) 'Binary': {'type': 'string', 'format': 'binary', if (sharedVersion.startsWith('3.0.')) 'nullable': true, 'minLength': 1, 'maxLength': 5, 'description': '[Bytes](./bytes.md)'},
                    },
                  },
              })}\r\n';
        if (coordinatedVersion != null) {
          shared.writeAsStringSync(sharedOriginal);
        }
        final originalBase = coordinated != null
            ? '# Keep original source\r\n${jsonEncode(coordinated)}\r\n'
            : formVersion != null && !ignoredBody
            ? '# Keep\nopenapi: $sourceVersion\ninfo: {title: Original, version: "1", description: "[Guide](/guide)"}\n'
                  'servers: [{url: https://fixture.invalid}]\npaths:\n  /form:\n    post:\n'
                  '      requestBody:\n        required: true\n        content:\n'
                  '          application/x-www-form-urlencoded:\n            schema: {type: object, required: [name], properties: {name: {type: string}, values: {type: array, items: {type: integer}}}}\n'
                  '            encoding: {values: {style: form}}\n'
                  '          multipart/form-data:\n            schema: {type: object, required: [name], properties: {name: {type: string}, values: {type: array, items: {type: integer}}}}\n'
                  '      responses: {"200": {description: Empty}}\n'
            : ignoredBody
            ? base.replaceFirst(
                'paths: {}',
                'paths: {"/data": {get: {requestBody: {required: true, content: {application/json: {schema: {type: string}, example: snow}}}, responses: {204: {description: Empty}}}}}',
              )
            : base;
        final uriSecurity =
            sourceVersion == '3.2.1' && formVersion != null && !ignoredBody;
        final original = uriSecurity
            ? '${originalBase}components:\n  securitySchemes:\n    Key: {type: apiKey, in: header, name: X-Key, deprecated: false}\n'
                  '    OAuth: {type: oauth2, flows: {implicit: {authorizationUrl: https://auth.invalid/authorize, scopes: {}}, '
                  'clientCredentials: {tokenUrl: https://auth.invalid/token, scopes: {}}}}\n'
                  '  schemas:\n    Equal: {if: {type: integer}, then: {type: string}, else: {type: string}}\n'
                  'security: [{"#/components/securitySchemes/OAuth": []}, {"#/components/securitySchemes/Key": []}, {"${file.uri}#/components/securitySchemes/Key": []}]\n'
            : originalBase;
        file.writeAsStringSync(original);
        final authenticationConfiguration = uriSecurity
            ? 'version: 1\nroots: [{name: api, path: api.yaml}]\nenvironments:\n  manual:\n'
                  '    authentication:\n      alternative: 2\n      schemes:\n'
                  '        "#/components/securitySchemes/Key": {secretRef: 11111111-1111-4111-8111-111111111111}\n'
                  '        "${file.uri}#/components/securitySchemes/Key": {secretRef: 11111111-1111-4111-8111-111111111111}\n'
            : null;
        if (authenticationConfiguration != null) {
          File('${temp.path}/busyapi.yaml')
              .writeAsStringSync(authenticationConfiguration);
        }
        final c = WorkspaceController(
          EngineProcess(executable: runtimeNode, helper: runtimeHelper),
          StateLocations(
            config: '${temp.path}/config',
            state: '${temp.path}/state',
            cache: '${temp.path}/cache',
          ),
        );
        Map<String, List<bool>>? sourceOutcomes;
        Map<String, List<bool>>? sourceContextOutcomes;
        Future<void>? dialog;
        Future<void> ready(bool Function() condition) async {
          final watch = Stopwatch()..start();
          await tester.pump();
          while (!condition() && watch.elapsed < const Duration(seconds: 20)) {
            await tester.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 20)),
            );
            await tester.pump(const Duration(milliseconds: 20));
          }
          expect(condition(), true, reason: '${c.error}');
          await tester.pumpAndSettle();
        }

        try {
          await tester.runAsync(() async {
            await c.initialize();
            await c.open(uriSecurity ? temp.path : file.path);
            c.sourceEdit(c.root!, original.replaceFirst('Original', 'Unsaved'));
            if (coordinatedVersion != null) {
              final buffer = await c.project!.buffer(shared.uri.toString());
              c.sourceEdit(
                buffer.id,
                buffer.text.replaceFirst(
                  '"title":"Shared"',
                  '"title":"Shared working"',
                ),
              );
            }
            await c.analyse();
            if (coordinatedVersion != null) {
              sourceOutcomes = await _responseOutcomes(c.project!, c.root!);
              expect(sourceOutcomes, isNotEmpty);
              if (swagger) {
                sourceContextOutcomes = await _contextRequestOutcomes(
                  c.project!,
                  c.root!,
                );
                expect(sourceContextOutcomes, {
                  'application/json': [true, false],
                });
              }
            }
          });
          await tester.pumpWidget(
            MaterialApp(
              theme: buildBusyApiTheme(
                brightness: Brightness.light,
                accentColor: Colors.blue,
              ),
              localizationsDelegates: AppLocalizations.localizationsDelegates,
              supportedLocales: AppLocalizations.supportedLocales,
              home: Builder(
                builder: (context) => Scaffold(
                  body: TextButton(
                    onPressed: () => dialog = showMigrationReview(
                      context,
                      c,
                      reveal: (_) async {},
                    ),
                    child: const Text('Migrate'),
                  ),
                ),
              ),
            ),
          );
          await tester.runAsync(() => tester.tap(find.text('Migrate')));
          final review = find.widgetWithText(
            BusyApiDialogButton,
            'Review migration',
          );
          await ready(() => review.evaluate().isNotEmpty);
          if (formVersion != null) {
            final target = find.byWidgetPredicate(
              (widget) =>
                  widget is BusyApiComboRow<String> &&
                  widget.title == 'Target specification',
            );
            final messenger = TestDefaultBinaryMessengerBinding
                .instance
                .defaultBinaryMessenger;
            const channel = MethodChannel('busyapi/native_menus');
            messenger.setMockMethodCallHandler(channel, (call) async {
              if (call.method != 'show') return null;
              final entries = (call.arguments as Map)['entries'] as List;
              final index = entries.indexWhere(
                (entry) => entry['label'] == '2.0',
              );
              expect(index, greaterThanOrEqualTo(0));
              return index;
            });
            addTearDown(
              () => messenger.setMockMethodCallHandler(channel, null),
            );
            await tester.tap(target);
            await tester.pumpAndSettle();
          }

          await tester.runAsync(() => tester.tap(review));
          final destination = find.widgetWithText(
            BusyApiDialogButton,
            'Review output',
          );
          await ready(() => destination.evaluate().isNotEmpty);
          await tester.runAsync(() => tester.tap(destination));
          if (ignoredBody) {
            final choice = find.byWidgetPredicate(
              (widget) =>
                  widget is BusyApiComboRow<String> &&
                  widget.title == 'migration.body.ignored-activation',
            );
            await ready(() => choice.evaluate().isNotEmpty);
            final publish = find.widgetWithText(
              BusyApiDialogButton,
              'Create migrated copy',
            );
            expect(
              tester.widget<BusyApiDialogButton>(publish).onPressed,
              isNull,
            );
            expect(
              Directory('${temp.path}/busyapi-migrated').existsSync(),
              false,
            );
            final messenger = TestDefaultBinaryMessengerBinding
                .instance
                .defaultBinaryMessenger;
            const channel = MethodChannel('busyapi/native_menus');
            messenger.setMockMethodCallHandler(channel, (call) async {
              if (call.method != 'show') return null;
              final entries = (call.arguments as Map)['entries'] as List;
              final index = entries.indexWhere(
                (entry) =>
                    entry['label'] ==
                    'Omit the ignored request-body declaration from the copy',
              );
              expect(index, greaterThanOrEqualTo(0));
              return index;
            });
            addTearDown(
              () => messenger.setMockMethodCallHandler(channel, null),
            );
            await tester.ensureVisible(choice);
            await tester.tap(choice);
            await tester.pumpAndSettle();
            expect(
              find.text(
                'Omit the ignored request-body declaration from the copy',
              ),
              findsOneWidget,
            );
            await tester.runAsync(() => tester.tap(review));
          }
          await ready(
            () => find.byType(BusyApiReviewComparison).evaluate().isNotEmpty,
          );
          final comparison = tester.widget<BusyApiReviewComparison>(
            find.byType(BusyApiReviewComparison),
          );
          expect(comparison.before, contains('Unsaved'));
          expect(comparison.after, contains(targetVersion));
          expect(comparison.after, contains('[Guide](/guide)'));
          if (sharedBinary) {
            expect(comparison.after, contains('application/octet-stream'));
          }
          if (uriSecurity) {
            expect(
              find.byWidgetPredicate(
                (widget) =>
                    widget is SelectableText &&
                    (widget.data?.contains(
                          '#/components/securitySchemes/Key → ',
                        ) ??
                        false),
              ),
              findsNWidgets(2),
            );
            expect(
              find.byWidgetPredicate(
                (widget) =>
                    widget is SelectableText &&
                    (widget.data?.startsWith(
                          'manual · Alternative 3 → Alternative ',
                        ) ??
                        false),
              ),
              findsOneWidget,
            );
            expect(
              File('${temp.path}/busyapi.yaml').readAsStringSync(),
              authenticationConfiguration,
            );
          }
          expect(
            find.text('${file.uri} · $sourceVersion → $targetVersion'),
            findsOneWidget,
          );
          if (coordinatedVersion != null) {
            expect(
              find.text('${shared.uri} · $sharedVersion → $targetVersion'),
              findsOneWidget,
            );
          }
          if (formVersion != null && !ignoredBody) {
            expect(comparison.after, contains('formData'));
            expect(comparison.after, isNot(contains('requestBody')));
          }
          if (ignoredBody) {
            expect(comparison.before, contains('requestBody'));
            expect(comparison.after, isNot(contains('requestBody')));
          }
          final reviewedFiles = <String, String>{};
          final resourceChoice = tester.widget<BusyApiComboRow<int>>(
            find.byWidgetPredicate((widget) => widget is BusyApiComboRow<int>),
          );
          for (final index in resourceChoice.values) {
            resourceChoice.onSelected(index);
            await tester.pumpAndSettle();
            final destination = tester
                .widgetList<SelectableText>(find.byType(SelectableText))
                .map((widget) => widget.data)
                .whereType<String>()
                .singleWhere(
                  (value) => value.startsWith(
                    Uri.directory('${temp.path}/busyapi-migrated').toString(),
                  ),
                );
            reviewedFiles[destination] = tester
                .widget<BusyApiReviewComparison>(
                  find.byType(BusyApiReviewComparison),
                )
                .after;
          }
          if (swagger && coordinatedVersion != null) {
            expect(
              reviewedFiles.values.any(
                (text) => text.contains('application/json'),
              ),
              true,
            );
          }
          if (sharedBinary) {
            expect(
              reviewedFiles.values.any((text) => text.contains('maxLength')),
              true,
            );
          }
          expect(file.readAsStringSync(), original);
          expect(c.buffer!.text, contains(sourceVersion));
          final publish = find.widgetWithText(
                BusyApiDialogButton,
                'Create migrated copy',
              ),
              path = '${temp.path}/busyapi-migrated';
          expect(Directory(path).existsSync(), false);
          if (stale) {
            await tester.runAsync(() async {
              if (sharedBinary || swagger && coordinatedVersion != null) {
                final buffer = await c.project!.buffer(shared.uri.toString());
                c.project!.store.replace(
                  buffer.id,
                  buffer.text.replaceFirst('Shared', 'Changed shared owner'),
                );
              } else {
                c.sourceEdit(
                  c.root!,
                  c.buffer!.text.replaceFirst('Unsaved', 'Changed again'),
                );
              }
              await c.analyse();
            });
            await ready(
              () =>
                  tester.widget<BusyApiDialogButton>(publish).onPressed == null,
            );
            expect(Directory(path).existsSync(), false);
          } else {
            expect(
              tester.widget<BusyApiDialogButton>(publish).onPressed,
              isNotNull,
            );
            await tester.runAsync(() => tester.tap(publish));
            await ready(
              () =>
                  File('$path/openapi.yaml').existsSync() &&
                  find
                      .text(
                        'The migrated copy was created. Original documents are preserved.',
                      )
                      .evaluate()
                      .isNotEmpty,
            );
            expect(
              File('$path/openapi.yaml').readAsStringSync(),
              contains(targetVersion),
            );
            expect(c.buffer!.text, contains(sourceVersion));
            expect(c.buffer!.dirty, true);
            await runWidgetIo(tester, () async {
              for (final entry in reviewedFiles.entries) {
                expect(
                  await File.fromUri(Uri.parse(entry.key)).readAsString(),
                  entry.value,
                );
              }
            });
            if (sourceOutcomes != null) {
              final cold = await runWidgetIo(
                tester,
                () => BusyProject.open(path, c.engine),
              );
              try {
                final outcomes = <String, List<bool>>{};
                for (final root in cold.roots) {
                  outcomes.addAll(
                    await runWidgetIo(
                      tester,
                      () => _responseOutcomes(cold, root.id),
                    ),
                  );
                }
                expect(outcomes, sourceOutcomes);
                if (sourceContextOutcomes != null) {
                  final contextOutcomes = <String, List<bool>>{};
                  for (final root in cold.roots) {
                    contextOutcomes.addAll(
                      await runWidgetIo(
                        tester,
                        () => _contextRequestOutcomes(cold, root.id),
                      ),
                    );
                  }
                  expect(contextOutcomes, sourceContextOutcomes);
                }
              } finally {
                cold.close();
              }
            }
            if (coordinatedVersion != null) {
              final manifest = jsonDecode(
                File('$path/busyapi.yaml').readAsStringSync(),
              ) as Map;
              expect(manifest['roots'], hasLength(2));
              final secondary = (manifest['roots'] as List)
                  .cast<Map>()
                  .singleWhere((root) => root['path'] != 'openapi.yaml');
              final copy = File('$path/${secondary['path']}')
                  .readAsStringSync();
              expect(copy, contains('Shared working'));
              expect(copy, contains(targetVersion));
              expect(shared.readAsStringSync(), sharedOriginal);
              expect(
                c.project!.store.get(shared.uri.toString()).text,
                contains('Shared working'),
              );
            }
            if (ignoredBody) {
              expect(c.buffer!.text, contains('requestBody'));
              expect(
                File('$path/openapi.yaml').readAsStringSync(),
                isNot(contains('requestBody')),
              );
            }
          }
          final close = find.widgetWithText(BusyApiDialogButton, 'Close');
          await ready(() => close.evaluate().isNotEmpty);
          await tester.runAsync(() => tester.tap(close));
          await tester.pumpAndSettle();
          await tester.runAsync(() => dialog!);
          expect(file.readAsStringSync(), original);
        } finally {
          await tester.pumpWidget(const SizedBox.shrink());
          await runWidgetIo(tester, c.shutdown);
          c.dispose();
          temp.deleteSync(recursive: true);
        }
      },
    );
  }
}

Future<Map<String, List<bool>>> _contextRequestOutcomes(
  BusyProject owner,
  String root,
) async {
  final checked = await owner.check(root);
  expect(checked['complete'], true, reason: '$checked');
  final outcomes = <String, List<bool>>{};
  for (final operation in (checked['operations'] as List).cast<Map>()) {
    if (operation['path'] != '/context' ||
        operation['method'].toString().toLowerCase() != 'post') {
      continue;
    }
    final plan = await owner.prepareRequest(
      root,
      resource: operation['resource'] as String,
      pointer: operation['pointer'] as String,
      occurrence: operation['occurrence'] as String?,
    );
    try {
      final body = plan.result['requestBody'] as Map;
      expect(body['required'], true);
      final content = (body['content'] as List).cast<Map>().single;
      expect(content['mediaType'], 'application/json');
      final definition = content['definition'], schema = content['schema'];
      final result = await plan.evaluateRuntime([
        for (final text in ['1', '"invalid"'])
          RuntimeSchemaInstance(
            subject: 'request-body',
            location: 'application/json',
            text: definition is Map ? base64Encode(utf8.encode(text)) : text,
            mediaType: definition is Map ? 'application/json' : null,
            mediaBase64: definition is Map,
            media: definition is Map
                ? RuntimeMediaTarget(
                    resource: definition['resource'] as String,
                    pointer: definition['pointer'] as String,
                  )
                : null,
            schemaResource: definition is Map
                ? null
                : schema['resource'] as String,
            schemaPointer: definition is Map
                ? null
                : schema['pointer'] as String,
          ),
      ]);
      expect(result['complete'], true, reason: '$result');
      final evaluations = (result['runtimeEvaluations'] as List).cast<Map>();
      expect(evaluations, hasLength(2));
      expect(
        evaluations.every((value) => value['complete'] == true),
        true,
        reason: '$result',
      );
      expect(evaluations.map((value) => value['valid']), [true, false]);
      outcomes['application/json'] = evaluations
          .map((value) => value['valid'] as bool)
          .toList();
    } finally {
      plan.close();
    }
  }
  return outcomes;
}

Future<Map<String, List<bool>>> _responseOutcomes(
  BusyProject owner,
  String root,
) async {
  final checked = await owner.check(root);
  expect(checked['complete'], true, reason: '$checked');
  final outcomes = <String, List<bool>>{};
  for (final operation in (checked['operations'] as List).whereType<Map>()) {
    final path = operation['path'];
    if (!const ['/items', '/literal', '/bytes', '/encoded'].contains(path)) {
      continue;
    }
    final plan = await owner.prepareRequest(
      root,
      resource: operation['resource'] as String,
      pointer: operation['pointer'] as String,
      occurrence: operation['occurrence'] as String?,
    );
    try {
      for (final response
          in (plan.result['responses'] as List).whereType<Map>()) {
        for (final content in (response['content'] as List).whereType<Map>()) {
          final type = content['mediaType'] as String;
          final json = type == 'application/json' || type.endsWith('+json');
          if (!json && type != 'application/octet-stream') continue;
          final texts = json
              ? path == '/items'
                    ? ['1', '"invalid"']
                    : path == '/literal'
                    ? ['{"payload":""}', '{"payload":"discarded"}']
                    : ['"a"', '""', 'null']
              : path == '/encoded'
              ? ['YWJj', 'YQ==', 'bad!']
              : ['', 'a', '123456'];
          final definition = content['definition'], schema = content['schema'];
          final result = await plan.evaluateRuntime([
            for (final text in texts)
              RuntimeSchemaInstance(
                subject: 'response-body',
                location: type,
                text: definition is Map
                    ? base64Encode(utf8.encode(text))
                    : text,
                mediaType: definition is Map ? type : null,
                mediaBase64: definition is Map,
                media: definition is Map
                    ? RuntimeMediaTarget(
                        resource: definition['resource'] as String,
                        pointer: definition['pointer'] as String,
                      )
                    : null,
                schemaResource: definition is Map
                    ? null
                    : schema['resource'] as String,
                schemaPointer: definition is Map
                    ? null
                    : schema['pointer'] as String,
              ),
          ]);
          final evaluations = (result['runtimeEvaluations'] as List)
              .whereType<Map>();
          expect(evaluations, hasLength(texts.length));
          expect(
            evaluations.every((value) => value['complete'] == true),
            true,
            reason: '$result',
          );
          outcomes['$path $type'] = evaluations
              .map((value) => value['valid'] as bool)
              .toList();
        }
      }
    } finally {
      plan.close();
    }
  }
  return outcomes;
}
