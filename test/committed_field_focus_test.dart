import 'dart:convert';
import 'dart:io';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/app/busyapi_design.dart';
import 'package:busyapi/src/designer/designer.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

void main() {
  for (final version in ['3.0.4', '3.1.2', '3.2.1']) {
    for (final format in ['yaml', 'json']) {
      testWidgets(
        'committed field blur keeps the next mounted input owner $version $format',
        (tester) async {
          tester.view.physicalSize = const Size(1200, 1000);
          tester.view.devicePixelRatio = 1;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);
          final directory = Directory.systemTemp.createTempSync(
            'busyapi-committed-field-',
          );
          final file = File('${directory.path}/root.$format');
          final original = format == 'json'
              ? '\ufeff{\r\n"openapi":"$version","info":{"title":"Start","version":"1"},\n"paths":{},"x-kept":9007199254740993.00}'
              : '\ufeffopenapi: $version\r\ninfo: {title: "Start", version: "1"}\npaths: {}\r\nx-kept: 9007199254740993.00';
          file.writeAsStringSync(original);
          final c = WorkspaceController(
            EngineProcess(executable: runtimeNode, helper: runtimeHelper),
            StateLocations(
              config: '${directory.path}/config',
              state: '${directory.path}/state',
              cache: '${directory.path}/cache',
            ),
          );
          final actions = <Future<void>>[], errors = <Object>[];
          Finder field(String label) => find.descendant(
            of: find.widgetWithText(BusyApiGroupedTextEntry, label),
            matching: find.byType(TextField),
          );
          try {
            await tester.runAsync(() async {
              await c.initialize();
              await c.open(file.path);
              await c.analyse();
            });
            await tester.pumpWidget(
              MaterialApp(
                theme: buildBusyApiTheme(
                  brightness: Brightness.light,
                  accentColor: Colors.blue,
                ),
                localizationsDelegates: AppLocalizations.localizationsDelegates,
                supportedLocales: AppLocalizations.supportedLocales,
                home: Scaffold(
                  body: ListenableBuilder(
                    listenable: c,
                    builder: (_, _) => Designer(
                      controller: c,
                      run: (action) => actions.add(
                        action().catchError((Object error) {
                          errors.add(error);
                        }),
                      ),
                      reveal: (_) {},
                    ),
                  ),
                ),
              ),
            );
            await tester.runAsync(() => tester.tap(field('Title')));
            await tester.pump();
            // The initial clean binding owns a client before the first edit.
            // Feedback invalidation must retain that focused input connection.
            final untouched = c.draft;
            final focused = tester.widget<TextField>(field('Title'));
            final inputClient =
                (tester.testTextInput.log
                            .lastWhere(
                              (call) => call.method == 'TextInput.setClient',
                            )
                            .arguments
                        as List)
                    .first;
            final connectionLog = tester.testTextInput.log.length;
            expect(untouched!.pending, false);
            expect(focused.focusNode!.hasFocus, true);
            c.schedule();
            await tester.pump();
            expect(c.analysis, isNull);
            expect(c.draft, same(untouched));
            expect(tester.widget<TextField>(field('Title')).readOnly, false);
            expect(
              tester.widget<TextField>(field('Title')).focusNode,
              same(focused.focusNode),
            );
            expect(focused.focusNode!.hasFocus, true);
            expect(tester.testTextInput.hasAnyClients, true);
            expect(
              tester.testTextInput.log
                  .skip(connectionLog)
                  .where((call) => call.method == 'TextInput.clearClient'),
              isEmpty,
            );
            expect(
              (tester.testTextInput.log
                          .lastWhere(
                            (call) => call.method == 'TextInput.setClient',
                          )
                          .arguments
                      as List)
                  .first,
              inputClient,
            );
            await tester.runAsync(
              () => tester.enterText(field('Title'), 'Committed'),
            );
            final input = tester.widget<TextField>(field('Title')).controller;
            c.schedule();
            await tester.pump();
            expect(c.analysis, isNull);
            expect(tester.widget<TextField>(field('Title')).readOnly, false);
            expect(
              tester.widget<TextField>(field('Title')).controller,
              same(input),
            );
            expect(input!.text, 'Committed');
            expect(c.buffer!.bytes(), utf8.encode(original));
            expect(c.draft!.pending, true);
            await runWidgetIo(tester, () async {
              expect(await c.flush(), true);
              await c.analyse();
            });
            await tester.pump();
            final bound = c.draft;
            final committedGeneration = c.buffer!.generation;
            expect(bound, isNotNull);
            expect(bound!.pending, false);
            expect(c.projection!['info']['value']['title'], 'Committed');

            // A real focus transition calls the already-committed Title's blur
            // handler before the next field sends input. Do not rebuild away
            // those mounted input callbacks or replace this with another bind.
            await tester.runAsync(() => tester.tap(field('API version')));
            await tester.pump();
            await tester.runAsync(() async {
              await Future.wait(actions);
            });
            expect(c.draft, same(bound));
            expect(c.buffer!.generation, committedGeneration);
            await tester.runAsync(() async {
              await c.persist();
              final records = await Directory(c.recovery.directory)
                  .list()
                  .where(
                    (entry) => entry is File && entry.path.endsWith('.json'),
                  )
                  .cast<File>()
                  .toList();
              expect(records, hasLength(1));
              expect(
                (jsonDecode(await records.single.readAsString())
                    as Map)['draft'],
                isNull,
              );
            });
            await tester.runAsync(
              () => tester.enterText(field('API version'), '2'),
            );
            expect(c.hasPendingFields, true);
            expect(c.draft!.values['version'], '2');
            await runWidgetIo(tester, () async {
              await c.persist();
              final records = await Directory(c.recovery.directory)
                  .list()
                  .where(
                    (entry) => entry is File && entry.path.endsWith('.json'),
                  )
                  .cast<File>()
                  .toList();
              expect(
                (jsonDecode(await records.single.readAsString())
                    as Map)['draft']['values']['version'],
                '2',
              );
              expect(await c.flush(), true);
              await c.analyse();
            });
            await tester.pump();
            expect(errors, isEmpty);
            expect(c.projection!['info']['value']['version'], '2');
            final expected = original
                .replaceFirst('Start', 'Committed')
                .replaceFirst('"1"', '"2"');
            expect(c.buffer!.hasBom, true);
            expect(c.buffer!.text, expected.substring(1));
            await runWidgetIo(tester, () async {
              c.sourceEdit(
                c.buffer!.id,
                c.buffer!.text.replaceFirst(
                  '9007199254740993.00',
                  '9007199254740993.000',
                ),
              );
              await c.persist();
              final records = await Directory(c.recovery.directory)
                  .list()
                  .where(
                    (entry) => entry is File && entry.path.endsWith('.json'),
                  )
                  .cast<File>()
                  .toList();
              expect(
                (jsonDecode(await records.single.readAsString())
                    as Map)['draft'],
                isNull,
              );
              await c.undo();
              expect(c.buffer!.text, expected.substring(1));
              await c.undo();
              expect(
                c.buffer!.text,
                original.replaceFirst('Start', 'Committed').substring(1),
              );
              await c.redo();
              await c.saveAll();
              expect(file.readAsBytesSync(), utf8.encode(expected));
            });
            await tester.pumpWidget(const SizedBox.shrink());
            await tester.runAsync(() async {
              await c.open(file.path);
              expect(c.buffer!.text, expected.substring(1));
              expect(c.buffer!.hasBom, true);
            });
          } finally {
            await tester.pumpWidget(const SizedBox.shrink());
            await runWidgetIo(tester, c.shutdown);
            c.dispose();
            directory.deleteSync(recursive: true);
          }
        },
      );
    }
  }
}
