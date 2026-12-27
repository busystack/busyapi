import 'dart:io';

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
import '../packages/busyapi_core/test/dependency_migration_support.dart';
import 'widget_io.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final (from, format, target, blocked, conditionalSchemas) in [
    for (final (from, format) in [('3.1.2', 'yaml'), ('3.2.1', 'json')])
      for (final target in ['3.0.4'])
        for (final blocked in [false, true])
          for (final conditionalSchemas in [false, true])
            (from, format, target, blocked, conditionalSchemas),
  ]) {
    testWidgets(
      '$from $format → $target shared-role=$blocked conditionalSchemas=$conditionalSchemas reviews dependency conversion before safe publication',
      (tester) async {
        tester.view.physicalSize = const Size(1400, 1200);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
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
        messenger.setMockMethodCallHandler(
          const MethodChannel('busyapi/native_menus'),
          (call) async {
            if (call.method != 'show') return null;
            final entries = (call.arguments as Map)['entries'] as List;
            final index = entries.indexWhere(
              (entry) =>
                  entry['label'] == target ||
                  (entry['label'] as String).endsWith('/model.yaml'),
            );
            expect(index, greaterThanOrEqualTo(0));
            return index;
          },
        );
        addTearDown(() {
          for (final name in [
            'yaru_window',
            'yaru_window/events',
            'busyapi/native_menus',
          ]) {
            messenger.setMockMethodCallHandler(MethodChannel(name), null);
          }
        });
        final temp = Directory.systemTemp.createTempSync(
              'busyapi-dependency-review-',
            ),
            file = File('${temp.path}/api.$format'),
            model = File('${temp.path}/model.yaml');
        final original = dependencyMigrationApi(
          from,
          format,
          sharedRole: blocked,
          conditionalSchemas: conditionalSchemas,
        );
        final modelOriginal = dependencyMigrationModel(
          conditionalSchemas: conditionalSchemas,
        );
        file.writeAsStringSync(original);
        model.writeAsStringSync(modelOriginal);
        final c = WorkspaceController(
          EngineProcess(executable: runtimeNode, helper: runtimeHelper),
          StateLocations(
            config: '${temp.path}/config',
            state: '${temp.path}/state',
            cache: '${temp.path}/cache',
          ),
        );
        Future<void>? dialog;
        List<bool>? originalOutcomes;
        Future<void> ready(bool Function() condition) async {
          final watch = Stopwatch()..start();
          await tester.pump();
          while (!condition() && watch.elapsed < const Duration(seconds: 20)) {
            await tester.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 20)),
            );
            await tester.pump(const Duration(milliseconds: 20));
          }
          expect(
            condition(),
            true,
            reason:
                '${c.error}; '
                '${tester.widgetList<BusyApiStatusBox>(find.byType(BusyApiStatusBox)).map((widget) => widget.message).toList()}; '
                '${tester.widgetList<BusyApiActionRow>(find.byType(BusyApiActionRow)).map((widget) => '${widget.title}: ${widget.subtitle}').toList()}',
          );
          await tester.pumpAndSettle();
        }

        try {
          await tester.runAsync(() async {
            await c.initialize();
            await c.open(file.path);
            c.sourceEdit(
              c.root!,
              original.replaceFirst('Original API 雪', 'Unsaved API 雪'),
            );
            final shared = await c.project!.buffer(model.uri.toString());
            c.sourceEdit(
              shared.id,
              shared.text.replaceFirst('Original model', 'Unsaved model'),
            );
            await c.analyse();
            if (!blocked) {
              originalOutcomes = await _dependencyOutcomes(c.project!, c.root!);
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
                    onPressed: () {
                      dialog = showMigrationReview(
                        context,
                        c,
                        reveal: (_) async {},
                      );
                    },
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
          if (target != '3.2.1') {
            final choice = find.byWidgetPredicate(
              (widget) =>
                  widget is BusyApiComboRow<String> &&
                  widget.title == 'Target specification',
            );
            await tester.tap(choice);
            await tester.pumpAndSettle();
          }
          await tester.runAsync(() => tester.tap(review));
          final destination = find.widgetWithText(
            BusyApiDialogButton,
            'Review output',
          );
          await ready(() => destination.evaluate().isNotEmpty);
          await tester.runAsync(() => tester.tap(destination));
          final publish = find.widgetWithText(
                BusyApiDialogButton,
                'Create migrated copy',
              ),
              path = '${temp.path}/busyapi-migrated';
          if (blocked) {
            await ready(
              () => find
                  .byWidgetPredicate(
                    (widget) =>
                        widget is BusyApiActionRow &&
                        widget.subtitle?.contains('model.yaml ') == true &&
                        widget.subtitle?.contains('/dependent') == true,
                  )
                  .evaluate()
                  .isNotEmpty,
            );
            expect(
              tester.widget<BusyApiDialogButton>(publish).onPressed,
              isNull,
            );
            expect(find.byType(BusyApiReviewComparison), findsNothing);
            expect(Directory(path).existsSync(), false);
          } else {
            await ready(
              () => find.byType(BusyApiReviewComparison).evaluate().isNotEmpty,
            );
            final comparison = tester.widget<BusyApiReviewComparison>(
              find.byType(BusyApiReviewComparison),
            );
            expect(comparison.before, contains('Unsaved API 雪'));
            expect(comparison.after, contains(target));
            expect(comparison.after, contains('9007199254740993.00'));
            expect(
              tester.widget<BusyApiDialogButton>(publish).onPressed,
              isNotNull,
            );
            final resourceChoice = tester.widget<BusyApiComboRow<int>>(
              find.byWidgetPredicate(
                (widget) => widget is BusyApiComboRow<int>,
              ),
            );
            final reviewedFiles = <String, String>{};
            BusyApiReviewComparison? sharedComparison;
            for (final index in resourceChoice.values) {
              resourceChoice.onSelected(index);
              await tester.pumpAndSettle();
              final current = tester.widget<BusyApiReviewComparison>(
                find.byType(BusyApiReviewComparison),
              );
              final destination = tester
                  .widgetList<SelectableText>(find.byType(SelectableText))
                  .map((widget) => widget.data)
                  .whereType<String>()
                  .singleWhere(
                    (value) => value.startsWith(Uri.directory(path).toString()),
                  );
              reviewedFiles[destination] = current.after;
              if (resourceChoice.labelFor(index) == model.uri.toString()) {
                sharedComparison = current;
              }
            }
            expect(sharedComparison, isNotNull);
            expect(
              sharedComparison!.before,
              c.project!.store.get(model.uri.toString()).text,
            );
            expect(
              sharedComparison.before,
              contains(
                conditionalSchemas ? 'dependentSchemas' : 'dependentRequired',
              ),
            );
            expect(sharedComparison.after, contains('Unsaved model'));
            expect(sharedComparison.after, contains('x-alias: *literal'));
            await tester.runAsync(() => tester.tap(publish));
            await ready(
              () =>
                  File('$path/openapi.$format').existsSync() &&
                  find
                      .text(
                        'The migrated copy was created. Original documents are preserved.',
                      )
                      .evaluate()
                      .isNotEmpty,
            );
            final output = File('$path/openapi.$format').readAsStringSync();
            expect(output, contains('Unsaved API 雪'));
            await runWidgetIo(tester, () async {
              for (final entry in reviewedFiles.entries) {
                expect(
                  await File.fromUri(Uri.parse(entry.key)).readAsString(),
                  entry.value,
                );
              }
              final copy = await BusyProject.open(path, c.engine);
              try {
                expect(
                  await _dependencyOutcomes(copy, copy.roots.single.id),
                  originalOutcomes,
                );
              } finally {
                copy.close();
              }
            });
            expect(output, contains(target));
            expect(output, contains('9007199254740993.00'));
          }
          expect(file.readAsStringSync(), original);
          expect(model.readAsStringSync(), modelOriginal);
          expect(
            c.buffer!.text,
            original.replaceFirst('Original API 雪', 'Unsaved API 雪'),
          );
          expect(c.buffer!.dirty, true);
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

Future<List<bool>> _dependencyOutcomes(BusyProject owner, String root) async {
  final captured = await owner.captureContractSnapshot(root);
  final result = await owner.engine.request('evaluateSchemas', {
    ...captured.snapshot.toJson(),
    'runtimeInstances': [
      for (final text in [
        'null',
        '{}',
        '{"flag":true}',
        '{"flag":true,"name":"雪"}',
        '{"flag":true,"name":"雪","n":9007199254740993}',
        '{"flag":true,"name":"雪","n":9007199254740992}',
        '{"flag":false}',
      ])
        RuntimeSchemaInstance(
          subject: 'response-body',
          location: 'Subject',
          text: text,
          schemaResource: root,
          schemaPointer: '/components/schemas/Subject',
        ).toJson(),
    ],
  });
  expect(result['complete'], true, reason: '$result');
  final evaluations = (result['runtimeEvaluations'] as List).whereType<Map>();
  expect(evaluations.every((value) => value['complete'] == true), true);
  final outcomes = evaluations.map((value) => value['valid'] as bool).toList();
  expect(outcomes, containsAll([true, false]));
  return outcomes;
}
