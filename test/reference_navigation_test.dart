import 'dart:convert';
import 'dart:io';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/app/busyapi_design.dart';
import 'package:busyapi/src/reference/reference_object.dart';
import 'package:busyapi/src/reference/reference_view.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

class _UnavailableReferenceEngine extends EngineProcess {
  _UnavailableReferenceEngine() : super(executable: runtimeNode, helper: runtimeHelper);
  bool failedPage = false;
  @override
  Future<Map<String, dynamic>> request(String method, Map<String, Object?> params,
      {String? requestId}) {
    if (method == 'referencePage') {
      failedPage = true;
      return Future.error(CoreFailure('reference.unavailable', 'Reference is unavailable'));
    }
    return super.request(method, params, requestId: requestId);
  }
}

void main() {
  testWidgets('an unavailable Reference page retains its captured Source reading hint', (tester) async {
    final temp = Directory.systemTemp.createTempSync('busyapi-reference-hint-');
    final source = File('${temp.path}/root.json')..writeAsStringSync(
      '{"openapi":"3.2.1","info":{"title":"Hint 雪😀","version":"1"},"paths":{}}');
    final engine = _UnavailableReferenceEngine();
    final c = WorkspaceController(engine, StateLocations(config: '${temp.path}/config',
      state: '${temp.path}/state', cache: '${temp.path}/cache'));
    late Map<String, dynamic> item;
    Map<String, dynamic>? revealed;
    try {
      await runWidgetIo(tester, () async {
        await c.initialize(); await c.open(source.path); await c.analyse();
        item = await c.project!.inspectObject(c.root!, c.root!, '/info');
        c.setMode('Reference');
      });
      await tester.pumpWidget(MaterialApp(
        theme: buildBusyApiTheme(brightness: Brightness.light, accentColor: Colors.blue),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(body: ReferenceObjectView(controller: c,
          target: ReferenceTarget.fromJson(item), reveal: (target) => revealed = target,
          open: (_) {})),
      ));
      final clock = Stopwatch()..start();
      while (!engine.failedPage && clock.elapsed < const Duration(seconds: 8)) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 10)));
        await tester.pump();
      }
      expect(engine.failedPage, true);
      await tester.pump();
      await tester.tap(find.widgetWithText(BusyApiActionRow, 'Reveal in Source'));
      expect(revealed?['resource'], item['resource']);
      expect(revealed?['pointer'], '/info');
      expect(revealed?['range'], item['range']);
      expect(revealed?['generation'], item['generation']);
      expect(revealed?['snapshot'], item['snapshot']);
      expect(source.readAsStringSync(), c.buffer!.text);
    } finally {
      await tester.pumpWidget(const SizedBox.shrink());
      await runWidgetIo(tester, c.shutdown); c.dispose();
      temp.deleteSync(recursive: true);
    }
  });
  for (final version in ['3.1.2', '3.2.1']) {
    testWidgets(
      'Reference $version follows explicit navigation and reviewed rename without reparse retargeting',
      (tester) async {
        tester.view.physicalSize = const Size(1100, 700);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final temp = Directory.systemTemp.createTempSync(
          'busyapi-reference-navigation-',
        );
        final file = File('${temp.path}/root.json');
        final original = jsonEncode({
          'openapi': version,
          'info': {
            'title': 'Reading',
            'version': '1',
            'contact': {'name': 'Owner'},
          },
          'paths': {},
          'components': {
            'schemas': {
              'Model': {
                'description': List.filled(
                  100,
                  'Readable schema line',
                ).join('\n'),
                'properties': {
                  'value': {'type': 'string'},
                },
                for (var i = 0; i < 40; i++) 'x-note-$i': 'Readable note $i',
              },
              'Use': {r'$ref': '#/components/schemas/Model'},
            },
          },
        });
        file.writeAsStringSync(original);
        WorkspaceController workspace() => WorkspaceController(
          EngineProcess(executable: runtimeNode, helper: runtimeHelper),
          StateLocations(
            config: '${temp.path}/config',
            state: '${temp.path}/state',
            cache: '${temp.path}/cache',
          ),
        );
        var c = workspace();
        Widget screen() => MaterialApp(
          theme: buildBusyApiTheme(
            brightness: Brightness.light,
            accentColor: Colors.blue,
          ),
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: Scaffold(
            body: ListenableBuilder(
              listenable: c,
              builder: (_, _) => ReferenceView(controller: c, reveal: (_) {}),
            ),
          ),
        );
        String? pointer() {
          final element = find
              .byType(ReferenceObjectView)
              .evaluate()
              .firstOrNull;
          return element == null
              ? null
              : (element.widget as ReferenceObjectView).target.location.pointer
                    as String?;
        }

        Future<void> ready(bool Function() condition) async {
          await tester.pump();
          final watch = Stopwatch()..start();
          while (!condition() && watch.elapsed < const Duration(seconds: 8)) {
            await tester.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 20)),
            );
            await tester.pump(const Duration(milliseconds: 20));
          }
          expect(
            condition(),
            true,
            reason:
                'Reference pointer=${pointer()} checking=${c.checking} error=${c.error}',
          );
          await tester.pumpAndSettle();
        }

        Future<void> select(String at) async {
          await runWidgetIo(tester, () async {
            await c.selectObject({
              'root': c.root,
              'resource': c.root,
              'pointer': at,
            });
            await c.analyse();
          });
          await ready(
            () => pointer() == at && find.text('Checking…').evaluate().isEmpty,
          );
        }

        ScrollController scroll() => tester
            .widget<ListView>(
              find
                  .descendant(
                    of: find.byType(ReferenceObjectView),
                    matching: find.byType(ListView),
                  )
                  .first,
            )
            .controller!;
        try {
          await runWidgetIo(tester, () async {
            await c.initialize();
            await c.open(file.path);
            c.mode = 'Reference';
            await c.selectObject({
              'root': c.root,
              'resource': c.root,
              'pointer': '/components/schemas/Model',
            });
            await c.analyse();
          });
          await tester.pumpWidget(screen());
          // Wait for the real helper page, not just its loading widget.
          await ready(
            () => find
                .descendant(
                  of: find.byType(ReferenceObjectView),
                  matching: find.byType(ListView),
                )
                .evaluate()
                .isNotEmpty,
          );
          await tester.drag(
            find
                .descendant(
                  of: find.byType(ReferenceObjectView),
                  matching: find.byType(ListView),
                )
                .first,
            const Offset(0, -650),
          );
          await tester.pumpAndSettle();
          final offset = scroll().offset;
          expect(offset, greaterThan(200));
          final root = c.root!,
              oldKey = (
                location: SourceLocation(
                  root,
                  root,
                  '/components/schemas/Model',
                ),
                data: false,
              );
          await tester.runAsync(() async {
            c.store!.replace(
              root,
              c.buffer!.text.replaceFirst('Reading', 'Unrelated edit'),
            );
            await c.analyse();
          });
          await ready(
            () => pointer() == '/components/schemas/Model' && !c.checking,
          );
          expect(scroll().offset, closeTo(offset, 1));
          await tester.runAsync(() async {
            final object = await c.project!.inspectObject(
              root,
              root,
              '/components/schemas/Model',
            );
            final plan = await c.project!.planComponentRename({
              'resource': root,
              'pointer': object['pointer'],
              'range': object['range'],
              'generation': object['generation'],
            }, 'Renamed');
            await c.applyRefactoring(c.project!, plan);
            await c.analyse();
          });
          await ready(
            () =>
                pointer() == '/components/schemas/Renamed' &&
                find
                    .descendant(
                      of: find.byType(ReferenceObjectView),
                      matching: find.byType(ListView),
                    )
                    .evaluate()
                    .isNotEmpty,
          );
          expect(scroll().offset, closeTo(offset, 1));
          expect(
            c.referenceObjects.containsKey(oldKey),
            false,
            reason: 'Disposed old pages must not resurrect their pre-rename state key',
          );
          await runWidgetIo(tester, () async {
            await c.undo();
            await c.analyse();
          });
          await ready(
            () =>
                pointer() == '/components/schemas/Model' &&
                find
                    .descendant(
                      of: find.byType(ReferenceObjectView),
                      matching: find.byType(ListView),
                    )
                    .evaluate()
                    .isNotEmpty,
          );
          expect(scroll().offset, closeTo(offset, 1));
          await runWidgetIo(tester, () async {
            await c.redo();
            await c.analyse();
          });
          await ready(
            () =>
                pointer() == '/components/schemas/Renamed' &&
                find
                    .descendant(
                      of: find.byType(ReferenceObjectView),
                      matching: find.byType(ListView),
                    )
                    .evaluate()
                    .isNotEmpty,
          );
          await select('/info/contact');
          await ready(() => find.text('Owner').evaluate().isNotEmpty);
          await tester.tap(
            find.widgetWithText(BusyApiActionRow, 'Go Back').first,
          );
          await tester.pump();
          await ready(
            () =>
                pointer() == '/components/schemas/Renamed' &&
                find
                    .descendant(
                      of: find.byType(ReferenceObjectView),
                      matching: find.byType(ListView),
                    )
                    .evaluate()
                    .isNotEmpty,
          );
          expect(c.selectedPointer, '/info/contact');
          await tester.runAsync(c.analyse);
          await ready(() => !c.checking);
          expect(
            pointer(),
            '/components/schemas/Renamed',
            reason: 'An unrelated reparse must not replay the last navigator command',
          );
          final current = c.buffer!.text;
          expect(file.readAsStringSync(), original);
          await tester.runAsync(() async {
            await publishSources(c.project!, [c.buffer!]);
            await c.persistView();
          });
          await tester.pumpWidget(const SizedBox.shrink());
          await runWidgetIo(tester, c.shutdown);
          c.dispose();
          c = workspace();
          await tester.runAsync(() async {
            await c.initialize();
            await c.open(file.path);
            await c.analyse();
          });
          await tester.pumpWidget(screen());
          await ready(
            () =>
                pointer() == '/components/schemas/Renamed' &&
                find
                    .descendant(
                      of: find.byType(ReferenceObjectView),
                      matching: find.byType(ListView),
                    )
                    .evaluate()
                    .isNotEmpty,
          );
          expect(scroll().offset, closeTo(offset, 1));
          expect(c.buffer!.text, current);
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
