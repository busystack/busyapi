import 'dart:convert';
import 'dart:io';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/app/busyapi_design.dart';
import 'package:busyapi/src/designer/designer.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final version in ['3.1.2', '3.2.1']) {
    for (final json in [false, true]) {
      testWidgets(
        'custom content $version $json has native creation, exact data and deliberate empty schema names',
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
              () => messenger.setMockMethodCallHandler(
                MethodChannel(channel),
                null,
              ),
            );
          }
          final temp = Directory.systemTemp.createTempSync(
            'busyapi-custom-content-',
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
          Future<void> waitFor(bool Function() ready) async {
            await tester.pump();
            final watch = Stopwatch()..start();
            while (!ready() &&
                errors.isEmpty &&
                watch.elapsed < const Duration(seconds: 8)) {
              await tester.runAsync(
                () => Future<void>.delayed(const Duration(milliseconds: 20)),
              );
              await tester.pump(const Duration(milliseconds: 20));
            }
            expect(errors, isEmpty);
            expect(
              ready(),
              true,
              reason:
                  'selection=${c.selectedPointer} error=${c.error} formApplying=${c.formApplying} checking=${c.checking} generation=${c.buffer?.generation} formGeneration=${c.form?.target.generation} messages=${tester.widgetList<Text>(find.byType(Text)).map((w) => w.data).whereType<String>().where((s) => s.contains(RegExp(r"(?:draft|proposal|edit|queue|worker|protocol)\.|Invalid JSON|retained"))).toList()}',
            );
            await tester.pumpAndSettle();
          }

          Future<void> tap(String label) async {
            final row = find.text(label).last;
            await tester.ensureVisible(row);
            await tester.runAsync(() => tester.tap(row));
            await tester.pump();
          }

          Future<void> enter(String label, String value) => tester.enterText(
            find
                .descendant(
                  of: find.widgetWithText(BusyApiGroupedTextEntry, label),
                  matching: find.byType(EditableText),
                )
                .last,
            value,
          );
          Future<void> finish() async {
            var done = false;
            await tester.runAsync(() async {
              pending!.then((_) => done = true);
            });
            await waitFor(() => done);
          }

          Future<void> select(String pointer) async {
            await runWidgetIo(tester, () async {
              await c.selectObject({
                'root': c.root,
                'resource': c.root,
                'pointer': pointer,
              });
              await c.analyse();
            });
            await tester.pump();
          }

          try {
            final file = File('${temp.path}/root.${json ? 'json' : 'yaml'}');
            final kept = jsonEncode({
              for (var i = 0; i < 251; i++)
                'x-kept-$i': {'value': i, r'$ref': 'payload literal'},
            });

            final original =
                '${json ? '' : '# retained 😀\r\n'}{"openapi":"$version","info":{"title":"T","version":"1","contact":$kept},"paths":{},"components":{"schemas":{"Model":{"properties":{}}}},"x-number":9007199254740993.00}';
            await runWidgetIo(tester, () async {
              await file.writeAsBytes([
                239,
                187,
                191,
                ...utf8.encode(original),
              ]);
              await c.initialize();
              await c.open(file.path);
              await c.selectObject({
                'root': c.root,
                'resource': c.root,
                'pointer': '/info/contact',
              });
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
                      run: (action) =>
                          pending = action().catchError((Object e) {
                            errors.add(e);
                          }),
                      reveal: (_) {},
                    ),
                  ),
                ),
              ),
            );
            await waitFor(
              () => find.text('Add extension…').evaluate().isNotEmpty,
            );
            await tap('Add extension…');
            await waitFor(() => c.form != null);
            await enter('Name', 'not-an-extension');
            await tap('Apply');
            await waitFor(
              () => find
                  .text(
                    'An extension name must start with x- and contain at most 4096 characters.',
                  )
                  .evaluate()
                  .isNotEmpty,
            );
            expect(c.buffer!.text, original);
            await tap('Cancel');
            await finish();
            expect(c.buffer!.text, original);
            await tap('Add extension…');
            await waitFor(() => c.form != null);
            await enter('Name', 'x-authored');
            const raw =
                '{"\$ref":"payload literal","paths":{"get":false},"n":9007199254740993,"d":1.00,"note":"😀\\nnext"}';
            await enter('JSON-compatible data value', raw);
            await tap('Apply');
            await finish();
            final authored = c.buffer!.text;
            expect(authored, contains(raw));
            expect(authored, contains('9007199254740993.00'));
            expect(c.analysis!['references'] as List, isEmpty);
            await runWidgetIo(tester, c.undo);

            expect(c.buffer!.text, original);
            await runWidgetIo(tester, c.redo);

            expect(c.buffer!.text, authored);
            await waitFor(
              () => find
                  .widgetWithText(BusyApiDialogButton, 'Last')
                  .evaluate()
                  .any(
                    (e) => (e.widget as BusyApiDialogButton).onPressed != null,
                  ),
            );
            await tap('Last');
            await waitFor(() => find.text('x-authored').evaluate().isNotEmpty);
            expect(find.text('x-kept-250'), findsOneWidget);
            expect(find.text('x-kept-0'), findsNothing);
            await select('/components/schemas/Model');
            await waitFor(
              () =>
                  find.text('Add custom schema keyword…').evaluate().isNotEmpty,
            );
            await tap('Add custom schema keyword…');
            await waitFor(() => c.form != null);
            await enter('Name', 'minimum');
            await tap('Apply');
            await waitFor(
              () => find
                  .text(
                    'Use the typed editor for this standard schema keyword.',
                  )
                  .evaluate()
                  .isNotEmpty,
            );
            expect(c.buffer!.text, authored);
            await enter('Name', 'custom-vocabulary');
            await enter('JSON-compatible data value', raw);
            await tap('Apply');
            await finish();
            final withCustom = c.buffer!.text;
            expect(withCustom, contains('"custom-vocabulary": $raw'));
            expect(c.analysis!['references'] as List, isEmpty);
            await select('/components/schemas/Model/properties');
            await waitFor(() => find.text('Add entry').evaluate().isNotEmpty);
            await tap('Add entry');
            await waitFor(() => c.form != null);
            await tap('Apply');
            await waitFor(
              () => find
                  .text('Enter a name or required URL before adding the entry.')
                  .evaluate()
                  .isNotEmpty,
            );
            await tap('Use an empty name');
            await tap('Apply');
            await finish();
            expect(c.selectedPointer, '/components/schemas/Model/properties/');
            await select('/components/schemas/Model/properties');
            await waitFor(
              () => find.text('(empty name)').evaluate().isNotEmpty,
            );
            final withEmpty = c.buffer!.text;
            await runWidgetIo(tester, c.undo);
            expect(c.buffer!.text, withCustom);
            await runWidgetIo(tester, c.redo);
            expect(c.buffer!.text, withEmpty);
            await tester.runAsync(() async {
              await publishSources(c.project!, [c.buffer!]);
              await c.open(file.path);
            });
            expect(c.buffer!.text, withEmpty);
            expect(c.buffer!.hasBom, true);
            expect(c.buffer!.text.endsWith('\n'), false);
            expect(file.readAsBytesSync().take(3), [239, 187, 191]);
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
