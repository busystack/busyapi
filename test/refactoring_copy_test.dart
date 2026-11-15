import 'dart:convert';
import 'dart:io';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/app/busyapi_design.dart';
import 'package:busyapi/src/designer/designer.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi/src/workspace/refactoring_review.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets(
    'native literal specialization review explains retained data and preserves cancel and history',
    (tester) async {
      tester.view.physicalSize = const Size(1400, 1100);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      for (final channel in ['yaru_window', 'yaru_window/events']) {
        messenger.setMockMethodCallHandler(
          MethodChannel(channel),
          (_) async => null,
        );
        addTearDown(
          () =>
              messenger.setMockMethodCallHandler(MethodChannel(channel), null),
        );
      }
      final directory = Directory.systemTemp.createTempSync(
        'busyapi-native-literal-review-',
      );
      final file = File('${directory.path}/api.json');
      final original = jsonEncode({
        'openapi': '3.2.1',
        'info': {'title': 'Owners', 'version': '1'},
        'paths': {
          '/value': {
            'get': {
              'responses': {
                '200': {r'$ref': '#/components/schemas/Owner/properties/Reply'},
              },
            },
          },
        },
        'components': {
          'schemas': {
            'Owner': {
              r'$id': 'https://schema.invalid/unrelated/base',
              'properties': {
                'Reply': {'description': '[Reply](reply.md)'},
              },
            },
            'Holder': {
              'default': {
                'type': 'integer',
                'minimum': 'EXACT',
                'description': '[Guide](guide.md)',
                'x-bytes': 'AAECA/7/AA==',
              },
            },
            'Use': {r'$ref': '#/components/schemas/Holder/default'},
          },
        },
      }).replaceFirst('"EXACT"', '9007199254740993.00');
      file.writeAsStringSync(original);
      final c = WorkspaceController(
        EngineProcess(executable: runtimeNode, helper: runtimeHelper),
        StateLocations(
          config: '${directory.path}/config',
          state: '${directory.path}/state',
          cache: '${directory.path}/cache',
        ),
      );
      Future<void>? action;
      RefactoringPlan? plan;
      Future<void> ready(bool Function() condition) async {
        final clock = Stopwatch()..start();
        while (!condition() && clock.elapsed < const Duration(seconds: 12)) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 20)),
          );
          await tester.pump(const Duration(milliseconds: 20));
        }
        expect(condition(), true, reason: c.error);
        await tester.pumpAndSettle();
      }

      try {
        await tester.runAsync(() async {
          await c.initialize();
          await c.open(file.path);
          final buffer = c.buffer!;
          plan = await c.project!.planComponentExtraction({
            'root': c.root,
            'resource': buffer.id,
            'generation': buffer.generation,
            'pointer': '/components/schemas/Holder/default',
          }, 'Independent');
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
                  onPressed: () => action = showRefactoringReview(
                    context,
                    c,
                    c.project!,
                    plan!,
                  ),
                  child: const Text('Open review'),
                ),
              ),
            ),
          ),
        );
        for (final accept in [false, true]) {
          await tester.tap(find.text('Open review'));
          await ready(
            () => find
                .textContaining('The original literal value stays')
                .evaluate()
                .isNotEmpty,
          );
          expect(
            find.textContaining('replace this occurrence with a reference'),
            findsNothing,
          );
          expect(c.buffer!.text, original);
          expect(file.readAsStringSync(), original);
          final button = find.widgetWithText(
            BusyApiDialogButton,
            accept ? 'Apply' : 'Cancel',
          );
          await tester.ensureVisible(button);
          await tester.runAsync(() => tester.tap(button));
          await ready(
            () => find
                .textContaining('The original literal value stays')
                .evaluate()
                .isEmpty,
          );
          await tester.runAsync(() => action!);
          if (!accept) expect(c.buffer!.text, original);
        }
        final accepted = c.buffer!.bytes();
        final data = jsonDecode(c.buffer!.text);
        expect(
          data['components']['schemas']['Holder']['default']['description'],
          '[Guide](guide.md)',
        );
        expect(
          data['components']['schemas']['Use'][r'$ref'],
          '#/components/schemas/Independent',
        );
        expect(c.buffer!.text, contains('9007199254740993.00'));
        await runWidgetIo(tester, () async {
          await c.undo();
          expect(c.buffer!.text, original);
          await c.redo();
          expect(c.buffer!.bytes(), accepted);
        });
        final destination = File('${directory.path}/nested/api.json');
        destination.parent.createSync();
        await tester.runAsync(() async {
          plan = await c.project!.planFileMove(c.buffer!.id, destination.path);
        });
        expect(
          plan!.result['sourceOwnership'][0]['effect'],
          'separated-contract-use',
        );
        await tester.tap(find.text('Open review'));
        await ready(
          () => find
              .textContaining('does not detach those dependencies')
              .evaluate()
              .isNotEmpty,
        );
        await tester.runAsync(
          () => tester.tap(find.widgetWithText(BusyApiDialogButton, 'Apply')),
        );
        await ready(
          () => find
              .textContaining('does not detach those dependencies')
              .evaluate()
              .isEmpty,
        );
        await tester.runAsync(() => action!);
        final moved = c.buffer!.bytes(), movedData = jsonDecode(c.buffer!.text);
        expect(
          movedData['components']['schemas']['Owner']['properties']['Reply']['description'],
          '[Reply](reply.md)',
        );
        expect(
          movedData['paths']['/value']['get']['responses']['200']['description'],
          '[Reply](<${file.uri.resolve('reply.md')}>)',
        );
        await runWidgetIo(tester, () async {
          await c.undo();
          expect(c.buffer!.bytes(), accepted);
          expect(c.buffer!.id, file.uri.toString());
          await c.redo();
          expect(c.buffer!.bytes(), moved);
          await c.saveAll();
        });
        expect(destination.readAsBytesSync(), moved);
        expect(file.existsSync(), false);
        expect(tester.takeException(), isNull);
      } finally {
        await tester.pumpWidget(const SizedBox.shrink());
        await runWidgetIo(tester, c.shutdown);
        c.dispose();
        directory.deleteSync(recursive: true);
      }
    },
  );
  for (final version in ['3.1.0', '3.1.1', '3.1.2', '3.2.0', '3.2.1']) {
    for (final json in [false, true]) {
      for (final (cross, identified) in [
        (false, false),
        (true, false),
        (false, true),
        (true, true),
      ]) {
        testWidgets(
          'native extraction and explicit inlining $version $json cross=$cross identified=$identified review, cancel and preserve history',
          (tester) async {
            tester.view.physicalSize = const Size(1400, 1100);
            tester.view.devicePixelRatio = 1;
            addTearDown(tester.view.resetPhysicalSize);
            addTearDown(tester.view.resetDevicePixelRatio);
            final messenger = TestDefaultBinaryMessengerBinding
                .instance
                .defaultBinaryMessenger;
            for (final channel in ['yaru_window', 'yaru_window/events']) {
              messenger.setMockMethodCallHandler(
                MethodChannel(channel),
                (_) async => null,
              );
              addTearDown(
                () => messenger.setMockMethodCallHandler(
                  MethodChannel(channel),
                  null,
                ),
              );
            }
            const menuChannel = MethodChannel('busyapi/native_menus');
            messenger.setMockMethodCallHandler(menuChannel, (call) async {
              if (call.method != 'show') return null;
              final entries = (call.arguments['entries'] as List).cast<Map>();
              final selected = entries.indexWhere(
                (entry) =>
                    entry['label'] ==
                    'models · models.${json ? 'json' : 'yaml'}',
              );
              expect(selected, greaterThanOrEqualTo(0));
              return selected;
            });
            addTearDown(
              () => messenger.setMockMethodCallHandler(menuChannel, null),
            );
            final temp = Directory.systemTemp.createTempSync(
              'busyapi-native-copy-',
            );
            final c = WorkspaceController(
              EngineProcess(executable: runtimeNode, helper: runtimeHelper),
              StateLocations(
                config: '${temp.path}/config',
                state: '${temp.path}/state',
                cache: '${temp.path}/cache',
              ),
            );
            final errors = <Object>[];
            Future<void>? pending;
            Future<void> waitFor(bool Function() condition) async {
              final timer = Stopwatch()..start();
              while (errors.isEmpty &&
                  timer.elapsed < const Duration(seconds: 12)) {
                await tester.pumpAndSettle();
                if (condition()) break;
                await tester.runAsync(
                  () => Future<void>.delayed(const Duration(milliseconds: 20)),
                );
                await tester.pump(const Duration(milliseconds: 20));
              }
              expect(errors, isEmpty);
              expect(
                condition(),
                true,
                reason:
                    'selection=${c.selectedPointer}; checking=${c.checking}/${c.checkingSemantics}; error=${c.error}; dialogs=${tester.widgetList<Text>(find.descendant(of: find.byType(BusyApiDialogShell), matching: find.byType(Text))).map((widget) => widget.data).toList()}',
              );
            }

            Future<void> settleAction() async {
              var done = false;
              await tester.runAsync(() async {
                pending!.then((_) => done = true);
              });
              await waitFor(() => done);
            }

            Future<void> button(String text) => tester.runAsync(
              () => tester.tap(find.widgetWithText(BusyApiDialogButton, text)),
            );
            try {
              final file = File('${temp.path}/root.${json ? 'json' : 'yaml'}');
              final destination = File(
                '${temp.path}/models.${json ? 'json' : 'yaml'}',
              );
              final value = {
                'openapi': version,
                'info': {'title': 'Copies', 'version': '1'},
                'paths': <String, Object?>{},
                'components': {
                  'schemas': {
                    'Owner': {
                      if (identified) r'$id': 'https://schemas.invalid/owner/',
                      'properties': {
                        'child': {
                          if (identified) r'$id': 'node',
                          if (identified) r'$anchor': 'public',
                          if (identified)
                            r'$schema':
                                'https://json-schema.org/draft/2020-12/schema',
                          'type': 'object',
                          r'$defs': {
                            'Known': {'type': 'integer'},
                          },
                          'properties': {
                            'value': false,
                            'shared': {
                              r'$ref': identified ? r'#/$defs/Known' : '#/components/schemas/Owner/properties/child/\$defs/Known',
                            },
                          },
                          'examples': [
                            {'value': 'EXACT'},
                          ],
                          'x-kept': {r'$ref': 'payload data'},
                        },
                      },
                    },
                  },
                },
              };
              var original = const JsonEncoder.withIndent('  ')
                  .convert(value)
                  .replaceAll('"EXACT"', '900719925474099312345');
              if (!json) {
                original = original.replaceFirst(
                  '"child": {',
                  '"child": &owned {',
                );
                original =
                    '# retained\r\n'
                    '${original.substring(0, original.length - 1)},\n'
                    '  "x-history": *owned\n}';
              }
              const pointer = '/components/schemas/Owner/properties/child';
              await runWidgetIo(tester, () async {
                await file.writeAsString('\ufeff$original');
                await destination.writeAsString(
                  jsonEncode({
                    'openapi': version,
                    'info': {'title': 'Models', 'version': '1'},
                    'paths': <String, Object?>{},
                  }),
                );
                await File('${temp.path}/busyapi.yaml').writeAsString(
                  'version: 1\nroots:\n  - name: working\n    path: ${file.uri.pathSegments.last}\n  - name: models\n    path: ${destination.uri.pathSegments.last}\n',
                );
                await c.initialize();
                await c.open(temp.path);
                await c.selectRoot(file.uri.toString());
                await c.selectObject({
                  'root': c.root,
                  'resource': c.root,
                  'pointer': pointer,
                });
                await c.analyse();
              });
              await tester.pumpWidget(
                MaterialApp(
                  theme: buildBusyApiTheme(
                    brightness: Brightness.light,
                    accentColor: Colors.blue,
                  ),
                  localizationsDelegates:
                      AppLocalizations.localizationsDelegates,
                  supportedLocales: AppLocalizations.supportedLocales,
                  home: Scaffold(
                    body: ListenableBuilder(
                      listenable: c,
                      builder: (_, _) => Designer(
                        controller: c,
                        run: (action) =>
                            pending = action().catchError((Object error) {
                              errors.add(error);
                            }),
                        reveal: (_) {},
                      ),
                    ),
                  ),
                ),
              );
              final buffer = c.buffer!, originalBytes = buffer.bytes();
              if (!json) {
                final item = (await tester.runAsync(
                  () => c.project!.inspectObject(c.root!, buffer.id, pointer),
                ))!;
                expect(item['shared'], true);
                expect(c.scopeSafe(item), false);
                expect(c.scopeSafe(item, reviewedCopy: true), true);
              }
              if (version == '3.1.2' && !json && !cross) {
                final item = await tester.runAsync(
                  () => c.project!.inspectObject(c.root!, buffer.id, pointer),
                );
                final captured = c.beginForm(
                  'object.extract',
                  item!,
                  const {},
                  {'name': '', 'destination': buffer.id},
                );
                captured.edit('name', 'RecoveredName');
                await tester.runAsync(c.persist);
                c.form = FormSession.restore(captured.recovery());
                await tester.runAsync(() async {
                  pending = resumeCapturedForm(
                    tester.element(find.byType(Designer)),
                    c,
                  );
                });
                final recoveredField = find.descendant(
                  of: find.widgetWithText(BusyApiGroupedTextEntry, 'Name'),
                  matching: find.byType(TextField),
                );
                await waitFor(
                  () =>
                      recoveredField.evaluate().isNotEmpty &&
                      find.byType(BusyApiDialogShell).evaluate().isNotEmpty,
                );
                expect(
                  tester.widget<TextField>(recoveredField).controller!.text,
                  'RecoveredName',
                );
                expect(buffer.bytes(), originalBytes);
                await button('Cancel');
                await settleAction();
                expect(c.form, isNull);
                expect(c.restoringForm, isNull);
              }
              Future<void> extractionReview() async {
                await waitFor(
                  () => find
                      .widgetWithText(BusyApiActionRow, 'Extract to component…')
                      .evaluate()
                      .any((e) => (e.widget as BusyApiActionRow).onTap != null),
                );
                await tester.runAsync(
                  () => tester.tap(
                    find.widgetWithText(
                      BusyApiActionRow,
                      'Extract to component…',
                    ),
                  ),
                );
                final field = find.descendant(
                  of: find.widgetWithText(BusyApiGroupedTextEntry, 'Name'),
                  matching: find.byType(TextField),
                );
                await waitFor(
                  () =>
                      find.byType(BusyApiDialogShell).evaluate().isNotEmpty &&
                      field.evaluate().any(
                        (e) => ModalRoute.of(e)?.isCurrent == true,
                      ),
                );
                await tester.runAsync(
                  () => tester.enterText(field, 'Extracted'),
                );
                if (cross) {
                  await tester.runAsync(
                    () => tester.tap(find.text('Component destination')),
                  );
                  await waitFor(
                    () =>
                        tester
                            .widget<BusyApiComboRow<String>>(
                              find.widgetWithText(
                                BusyApiComboRow<String>,
                                'Component destination',
                              ),
                            )
                            .selected ==
                        destination.uri.toString(),
                  );
                }
                await button('Apply');
                await waitFor(
                  () => find
                      .text('Review component extraction')
                      .evaluate()
                      .any((e) => ModalRoute.of(e)?.isCurrent == true),
                );
              }

              await extractionReview();
              expect(buffer.bytes(), originalBytes);
              final retiredApply = tester
                  .widget<BusyApiDialogButton>(
                    find.widgetWithText(BusyApiDialogButton, 'Apply'),
                  )
                  .onPressed!;
              await button('Cancel');
              retiredApply();
              await settleAction();
              expect(buffer.bytes(), originalBytes);
              await extractionReview();
              final readingKey = (
                location: SourceLocation(c.root, buffer.id, pointer),
                format: 'description',
              );
              final destinationId = cross
                  ? destination.uri.toString()
                  : buffer.id;
              final movedReadingKey = (
                location: SourceLocation(
                  c.root,
                  destinationId,
                  '/components/schemas/Extracted',
                ),
                format: 'description',
              );
              final ownerTreeKey = SourceLocation(
                c.root,
                buffer.id,
                '/components/schemas/Owner',
              );
              c.sourceFoldViews[SourceLocation(c.root, buffer.id, '')] = [
                pointer,
                '/components/schemas/Owner',
                if (!cross) '/info',
              ];
              if (cross) {
                c.sourceFoldViews[SourceLocation(c.root, destinationId, '')] = [
                  '/info',
                ];
              }
              c.referenceText[readingKey] = {'page': 1};
              c.schemaTrees[ownerTreeKey] = (
                expanded: {
                  '/components/schemas/Owner',
                  pointer,
                  '$pointer/properties',
                },
                counts: {pointer: 50},
                selection: pointer,
                scroll: 0.0,
              );
              final retiredFoldRevision = c.semanticViewRevision;
              await button('Apply');
              await settleAction();
              c.rememberSourceFolds(
                c.project!,
                c.root!,
                buffer.id,
                const [],
                viewRevision: retiredFoldRevision,
              );
              expect(
                c.sourceFolds(c.root!, destinationId),
                containsAll(['/info', '/components/schemas/Extracted']),
              );
              final extracted = buffer.bytes();
              if (!json) {
                final history = jsonDecode(
                  buffer.text.substring(buffer.text.indexOf('{')),
                )['x-history'];
                expect(history['type'], 'object');
                expect(history[r'$ref'], isNull);
                expect(history['x-kept'][r'$ref'], 'payload data');
              }
              expect(c.selectedPointer, '/components/schemas/Extracted');
              expect(
                c.selectedResource,
                cross ? destination.uri.toString() : buffer.id,
              );
              final definition = c.store!.get(c.selectedResource!);
              expect(definition.text, contains('900719925474099312345'));
              if (identified) {
                expect(
                  jsonDecode(
                    definition.text.substring(definition.text.indexOf('{')),
                  )['components']['schemas']['Extracted'][r'$id'],
                  'https://schemas.invalid/owner/node',
                );
              }
              expect(buffer.hasBom, true);
              expect(c.referenceText.containsKey(readingKey), false);
              expect(c.referenceText.containsKey(movedReadingKey), true);
              {
                final movedTree =
                    c.schemaTrees[SourceLocation(
                      c.root,
                      destinationId,
                      '/components/schemas/Extracted',
                    )]!;
                expect(
                  movedTree.expanded,
                  contains('/components/schemas/Extracted/properties'),
                );
              }
              final beforeMove = {
                for (final path in [file, destination])
                  path.uri.toString():
                      c.store!.buffers[path.uri.toString()]?.bytes() ??
                      path.readAsBytesSync(),
              };
              Future<void> moveReview() async {
                await waitFor(
                  () => find
                      .widgetWithText(BusyApiActionRow, 'Move definition…')
                      .evaluate()
                      .any((e) => (e.widget as BusyApiActionRow).onTap != null),
                );
                await tester.runAsync(
                  () => tester.tap(
                    find.widgetWithText(BusyApiActionRow, 'Move definition…'),
                  ),
                );
                final name = find.descendant(
                  of: find.widgetWithText(
                    BusyApiGroupedTextEntry,
                    'Destination component name',
                  ),
                  matching: find.byType(TextField),
                );
                await waitFor(
                  () => name.evaluate().any(
                    (e) => ModalRoute.of(e)?.isCurrent == true,
                  ),
                );
                expect(
                  tester.widget<TextField>(name).controller!.text,
                  'Extracted',
                );
                await tester.runAsync(() => tester.enterText(name, 'Stored'));
                if (!cross) {
                  await tester.runAsync(
                    () => tester.tap(find.text('Component destination')),
                  );
                  await waitFor(
                    () =>
                        tester
                            .widget<BusyApiComboRow<String>>(
                              find.widgetWithText(
                                BusyApiComboRow<String>,
                                'Component destination',
                              ),
                            )
                            .selected ==
                        destination.uri.toString(),
                  );
                }
                await button('Apply');
                await waitFor(
                  () => find
                      .text('Review definition move')
                      .evaluate()
                      .any((e) => ModalRoute.of(e)?.isCurrent == true),
                );
              }

              await moveReview();
              expect(
                find.textContaining('keep its original public component name'),
                findsOneWidget,
              );
              await button('Cancel');
              await settleAction();
              for (final entry in beforeMove.entries) {
                expect(
                  c.store!.buffers[entry.key]?.bytes() ??
                      File.fromUri(Uri.parse(entry.key)).readAsBytesSync(),
                  entry.value,
                );
              }
              await moveReview();
              await button('Apply');
              await settleAction();
              expect(c.selectedPointer, '/components/schemas/Stored');
              expect(c.selectedResource, destination.uri.toString());
              final moved = c.store!.get(destination.uri.toString()).bytes();
              expect(c.store!.get(destinationId).text, contains('Stored'));
              expect(
                c.store!.get(destination.uri.toString()).text,
                contains('900719925474099312345'),
              );
              await runWidgetIo(tester, c.undo);
              expect(c.selectedPointer, '/components/schemas/Extracted');
              expect(c.selectedResource, destinationId);
              for (final entry in beforeMove.entries) {
                expect(c.store!.get(entry.key).bytes(), entry.value);
              }
              await runWidgetIo(tester, c.redo);
              expect(c.store!.get(destination.uri.toString()).bytes(), moved);
              await runWidgetIo(tester, c.undo);
              await runWidgetIo(tester, c.undo);
              expect(buffer.bytes(), originalBytes);
              expect(c.selectedPointer, pointer);
              expect(c.selectedResource, buffer.id);
              expect(c.sourceFolds(c.root!, buffer.id), contains(pointer));
              expect(c.referenceText.containsKey(readingKey), true);
              final restoredTree = c.schemaTrees[ownerTreeKey]!;
              expect(restoredTree.expanded, contains('$pointer/properties'));
              await runWidgetIo(tester, c.redo);
              expect(buffer.bytes(), extracted);
              expect(c.selectedPointer, '/components/schemas/Extracted');
              if (identified) {
                await tester.runAsync(() async {
                  await expectLater(
                    c.project!.planReferenceInlining({
                      'root': c.root,
                      'resource': buffer.id,
                      'pointer': pointer,
                      'generation': buffer.generation,
                    }),
                    throwsA(
                      isA<CoreFailure>().having(
                        (error) => error.code,
                        'code',
                        'refactor.inline.schema-resource',
                      ),
                    ),
                  );
                  await c.saveAll();
                });
                expect(file.readAsBytesSync(), buffer.bytes());
                expect(tester.takeException(), isNull);
                return;
              }
              await tester.runAsync(
                () => c.selectObject({
                  'root': c.root,
                  'resource': buffer.id,
                  'pointer': pointer,
                }),
              );
              await waitFor(
                () => find
                    .widgetWithText(BusyApiActionRow, 'Inline this occurrence…')
                    .evaluate()
                    .any((e) => (e.widget as BusyApiActionRow).onTap != null),
              );
              await tester.runAsync(
                () => tester.tap(
                  find.widgetWithText(
                    BusyApiActionRow,
                    'Inline this occurrence…',
                  ),
                ),
              );
              await waitFor(
                () => find
                    .text('Review reference inlining')
                    .evaluate()
                    .any((e) => ModalRoute.of(e)?.isCurrent == true),
              );
              expect(buffer.bytes(), extracted);
              expect(
                find.textContaining('does not detach those dependencies'),
                findsOneWidget,
              );
              final usages = find.byType(BusyApiSwitchRow);
              expect(usages, findsOneWidget);
              await tester.runAsync(() => tester.tap(usages));
              await tester.pumpAndSettle();
              expect(
                find.textContaining(
                  'The copied reference retains this original shared target.',
                ),
                findsOneWidget,
              );
              expect(
                find.textContaining(
                  '/components/schemas/Extracted/\$defs/Known',
                ),
                findsWidgets,
              );
              await button('Apply');
              await settleAction();
              final inlined = buffer.bytes(),
                  decoded = jsonDecode(
                    buffer.text.substring(buffer.text.indexOf('{')),
                  );
              expect(
                decoded['components']['schemas']['Owner']['properties']['child']['type'],
                'object',
              );
              final definitionData = jsonDecode(
                definition.text.substring(definition.text.indexOf('{')),
              );
              expect(
                definitionData['components']['schemas']['Extracted']['type'],
                'object',
              );
              await runWidgetIo(tester, c.undo);
              expect(buffer.bytes(), extracted);
              await runWidgetIo(tester, c.redo);
              expect(buffer.bytes(), inlined);
              await tester.runAsync(c.saveAll);
              expect(file.readAsBytesSync(), inlined);
              if (cross) {
                expect(destination.readAsBytesSync(), definition.bytes());
              }
              expect(tester.takeException(), isNull);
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
  }
}
