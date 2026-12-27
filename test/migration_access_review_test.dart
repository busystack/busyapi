import 'dart:convert';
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
import 'widget_io.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  for (final (from, target, flag, required, blocked, fallback) in [
    for (final (from, target) in [
      ('3.0.4', '3.1.2'), ('3.0.4', '3.2.1'),
      ('3.1.2', '3.0.4'), ('3.2.1', '3.0.4'),
      ('3.1.2', '3.2.1'), ('3.2.1', '3.1.2'),
    ])
      for (final flag in ['readOnly', 'writeOnly'])
        for (final required in [false, true])
          (from, target, flag, required, false, false),
    for (final from in ['3.0.4', '3.1.2', '3.2.1'])
      for (final required in [false, true])
        (from, '2.0', 'readOnly', required, false, false),
    for (final from in ['3.0.4', '3.1.2', '3.2.1'])
      (from, '2.0', 'writeOnly', false, true, false),
    for (final target in ['3.0.4', '3.1.2', '3.2.1'])
      for (final required in [false, true])
        ('2.0', target, 'readOnly', required, false, false),
    ('3.0.4', '3.2.1', 'readOnly', true, false, true),
  ]) {
    testWidgets(
      '$from → $target $flag required=$required fallback=$fallback reviews access semantics before creating a copy',
      (tester) async {
        tester.view.physicalSize = const Size(1400, 1200);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final messenger =
            TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
        var menuChoice = target;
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
              (entry) => entry['label'] == menuChoice,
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
              'busyapi-access-review-',
            ),
            file = File('${temp.path}/api.yaml');
        final legacy = from == '2.0';
        final schema = {r'$ref': legacy ? '#/definitions/Model' : '#/components/schemas/Model'};
        final model = {
          'type': 'object',
          if (fallback) 'discriminator': {'propertyName': 'value'},
          if (required) 'required': ['value'],
          'properties': {'value': {'type': 'string', flag: true}},
        };
        final original =
            '# Keep comments 雪\r\n${jsonEncode({
              legacy ? 'swagger' : 'openapi': from,
              'info': {'title': 'Original 雪', 'version': 'api-version'},
              if (legacy) ...{
                'host': 'api.invalid', 'schemes': ['https'],
                'consumes': ['application/json'], 'produces': ['application/json'],
              } else 'servers': [{'url': 'https://api.invalid'}],
              'paths': {
                '/value': {
                  'post': {
                    if (legacy) 'parameters': [{'in': 'body', 'name': 'body', 'schema': schema}] else 'requestBody': {
                      'content': {
                        'application/json': {'schema': schema},
                      },
                    },
                    'responses': {
                      if (fallback) '204': {'description': 'No content'} else
                        '200': {
                          'description': 'Shared response',
                          if (legacy) 'schema': schema else 'content': {
                            'application/json': {'schema': schema},
                          },
                        },
                    },
                  },
                },
              },
              if (legacy) 'definitions': {'Model': model} else 'components': {
                'schemas': {
                  'Model': model,
                  if (fallback) 'Child': {'allOf': [{r'$ref': '#/components/schemas/Model'}]},
                },
              },
              'x-exact': 'EXACT',
            }).replaceFirst('"EXACT"', '9007199254740993.000')}\r\n';
        file.writeAsStringSync(original);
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
          expect(condition(), true, reason: '${c.error}');
          await tester.pumpAndSettle();
        }

        try {
          await tester.runAsync(() async {
            await c.initialize();
            await c.open(file.path);
            c.sourceEdit(
              c.root!,
              original.replaceFirst('Original 雪', 'Unsaved 雪'),
            );
            await c.analyse();
            if (!blocked) originalOutcomes = await _accessOutcomes(c.project!, c.root!);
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
          if (fallback) {
            final choice = find.byWidgetPredicate(
              (widget) => widget is BusyApiComboRow<String> &&
                  widget.title == 'migration.discriminator.default',
            );
            await ready(() => choice.evaluate().isNotEmpty);
            expect(tester.widget<BusyApiDialogButton>(publish).onPressed, isNull);
            expect(Directory(path).existsSync(), false);
            final localizations = AppLocalizations.of(tester.element(choice))!;
            menuChoice = localizations.migrationDiscriminatorAlternative('Child');
            await tester.ensureVisible(choice);
            await tester.tap(choice);
            await tester.pumpAndSettle();
            expect(find.text(localizations.migrationDiscriminatorAlternative('Child')), findsOneWidget);
            expect(find.text('use-schema-as-default'), findsNothing);
            await tester.runAsync(() => tester.tap(review));
          }
          if (blocked) {
            await ready(
              () => find
                  .byWidgetPredicate(
                    (widget) => widget is BusyApiActionRow && widget.title == 'Swagger 2.0 has no standard writeOnly annotation; directional required-list specialization cannot preserve this active annotation',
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
            expect(comparison.before, contains('Unsaved 雪'));
            expect(comparison.after, contains(target));
            final resourceChoice = tester.widget<BusyApiComboRow<int>>(
              find.byWidgetPredicate((widget) => widget is BusyApiComboRow<int>),
            );
            final reviewedFiles = <String, String>{};
            for (final index in resourceChoice.values) {
              resourceChoice.onSelected(index);
              await tester.pumpAndSettle();
              final current = tester.widget<BusyApiReviewComparison>(find.byType(BusyApiReviewComparison));
              final destination = tester.widgetList<SelectableText>(find.byType(SelectableText))
                  .map((widget) => widget.data).whereType<String>()
                  .singleWhere((value) => value.startsWith(Uri.directory(path).toString()));
              reviewedFiles[destination] = current.after;
            }
            expect(reviewedFiles.values.any((text) => RegExp('"?$flag"?\\s*:\\s*true').hasMatch(text)), true,
                reason: 'The captured annotation remains in a reviewed source resource.');
            expect(comparison.after, contains('9007199254740993.000'));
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
            final output = File('$path/openapi.yaml').readAsStringSync();
            expect(output, contains('Unsaved 雪'));
            expect(output, contains(target));
            expect(output, contains('9007199254740993.000'));
            await runWidgetIo(tester, () async {
              for (final entry in reviewedFiles.entries) {
                expect(await File.fromUri(Uri.parse(entry.key)).readAsString(), entry.value);
              }
              final cold = await BusyProject.open(path, c.engine);
              try {
                expect(await _accessOutcomes(cold, cold.roots.single.id), originalOutcomes);
              } finally {cold.close();}
            });
          }
          expect(file.readAsStringSync(), original);
          expect(
            c.buffer!.text,
            original.replaceFirst('Original 雪', 'Unsaved 雪'),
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

Future<List<bool>> _accessOutcomes(BusyProject owner, String root) async {
  final checked = await owner.check(root, schemaEvaluation: false);
  expect(checked['complete'], true, reason: '$checked');
  final operation = (checked['operations'] as List).whereType<Map>().single;
  final plan = await owner.prepareRequest(root,
      resource: operation['resource'] as String, pointer: operation['pointer'] as String,
      occurrence: operation['occurrence'] as String?);
  try {
    final schemas = <(String, Map)>[
      for (final content in (plan.result['requestBody']['content'] as List).whereType<Map>())
        ('request-body', content['schema'] as Map),
      for (final response in (plan.result['responses'] as List).whereType<Map>())
        for (final content in (response['content'] as List).whereType<Map>())
          ('response-body', content['schema'] as Map),
    ];
    expect(schemas, isNotEmpty);
    final result = await plan.evaluateRuntime([
      for (final (subject, schema) in schemas)
        for (final text in ['{}', '{"value":"雪"}', '{"value":false}', '{"value":null}'])
          RuntimeSchemaInstance(subject: subject, location: '/value', text: text,
              schemaResource: schema['resource'] as String, schemaPointer: schema['pointer'] as String),
    ]);
    expect(result['complete'], true, reason: '$result');
    final evaluations = (result['runtimeEvaluations'] as List).whereType<Map>();
    expect(evaluations.every((value) => value['complete'] == true), true);
    return evaluations.map((value) => value['valid'] as bool).toList();
  } finally {plan.close();}
}
