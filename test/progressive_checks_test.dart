import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/app/busyapi_app.dart';
import 'package:busyapi/src/app/busyapi_design.dart';
import 'package:busyapi/src/designer/designer.dart';
import 'package:busyapi/src/app/system_accent.dart';
import 'package:busyapi/src/source/source_editor.dart';
import 'package:busyapi/src/workspace/problems_panel.dart';
import 'package:busyapi/src/workspace/document_status_bar.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

class _ProgressEngine extends EngineProcess {
  _ProgressEngine() : super(executable: runtimeNode, helper: runtimeHelper);
  Completer<void>? entered, release;
  String heldMethod = 'evaluateSchemas';
  final requests = <({String method, String? requestId})>[];
  bool failed = false;
  @override
  Future<Map<String, dynamic>> request(
    String method,
    Map<String, Object?> params, {
    String? requestId,
  }) async {
    requests.add((method: method, requestId: requestId));
    final gate = release;
    if (method == heldMethod && gate != null) {
      release = null;
      entered!.complete();
      await gate.future;
      if (failed) {
        throw CoreFailure('engine.exit', 'Synthetic schema adapter exit');
      }
    }
    return super.request(method, params, requestId: requestId);
  }
}

void main() {
  testWidgets(
    'workspace status remains checking until pending semantic evaluation completes',
    (tester) async {
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      for (final name in ['yaru_window', 'yaru_window/events']) {
        messenger.setMockMethodCallHandler(
          MethodChannel(name),
          (_) async => <String, Object?>{},
        );
      }
      addTearDown(() {
        for (final name in ['yaru_window', 'yaru_window/events']) {
          messenger.setMockMethodCallHandler(MethodChannel(name), null);
        }
      });
      final dir = Directory.systemTemp.createTempSync(
        'busyapi-progress-status-',
      );
      final engine = _ProgressEngine();
      final c = WorkspaceController(
        engine,
        StateLocations(
          config: '${dir.path}/config',
          state: '${dir.path}/state',
          cache: '${dir.path}/cache',
        ),
      );
      final gate = Completer<void>();
      Future<void>? pending;
      try {
        await tester.runAsync(() async {
          final file = File('${dir.path}/api.json')
            ..writeAsStringSync(
              jsonEncode({
                'openapi': '3.1.2',
                'info': {'title': 'Progress', 'version': '1'},
                'paths': {},
                'components': {
                  'schemas': {
                    'Count': {
                      'type': 'integer',
                      'examples': [1],
                    },
                  },
                },
              }),
            );
          await c.initialize();
          await c.open(file.path);
          await c.analyse();
        });
        await tester.pumpWidget(
          ProviderScope(
            overrides: [linuxAccentPlatformProvider.overrideWithValue(false)],
            child: BusyApiApp(controller: c),
          ),
        );
        await tester.pumpAndSettle();
        await tester.runAsync(() async {
          engine.entered = Completer<void>();
          engine.release = gate;
          pending = c.analyse();
          await engine.entered!.future.timeout(const Duration(seconds: 8));
        });
        await tester.pumpAndSettle();
        expect(c.checking, false);
        expect(c.checkingSemantics, true);
        expect(c.analysis!['status'], 'checking');
        expect(c.analysis!['complete'], false);
        String summary() => tester
            .widget<BusyApiDocumentStatusBar>(
              find.byType(BusyApiDocumentStatusBar),
            )
            .label;
        expect(summary(), contains('Checking…'));
        expect(summary(), isNot(contains('Complete for captured scope')));
        await tester.runAsync(() async {
          gate.complete();
          await pending!.timeout(const Duration(seconds: 8));
        });
        await tester.pumpAndSettle();
        expect(c.checkingSemantics, false);
        expect(summary(), isNot(contains('Checking…')));
        expect(
          summary(),
          contains(
            c.analysis!['complete'] == true
                ? 'Complete for captured scope'
                : 'Incomplete',
          ),
        );
        expect(tester.takeException(), isNull);
      } finally {
        if (!gate.isCompleted) gate.complete();
        await tester.runAsync(() async {
          await pending;
        });
        await tester.pumpWidget(const SizedBox.shrink());
        await runWidgetIo(tester, c.shutdown);
        c.dispose();
        dir.deleteSync(recursive: true);
      }
    },
  );

  for (final scenario in [
    'unchanged feedback',
    'cross-target flush',
    'prepared exact example',
    'restored generation',
    'late source edit',
    'replacement buffer',
  ]) {
    testWidgets('specialized form preparation preserves $scenario', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1500, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final messenger =
          TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      for (final name in ['yaru_window', 'yaru_window/events']) {
        messenger.setMockMethodCallHandler(
          MethodChannel(name),
          (_) async => <String, Object?>{},
        );
        addTearDown(
          () => messenger.setMockMethodCallHandler(MethodChannel(name), null),
        );
      }
      final temp = Directory.systemTemp.createTempSync(
        'busyapi-form-preparation-',
      );
      final file = File('${temp.path}/api.json');
      const original = r'''{
  "openapi": "3.2.1",
  "info": {"title": "Current", "version": "1"},
  "paths": {
    "/p": {
      "get": {
        "summary": "Before",
        "responses": {
          "200": {
            "description": "Before",
            "content": {
              "application/json": {
                "schema": {"type": "object", "properties": {"count": {"type": "number"}}},
                "example": {"count": 9007199254740993.00}
              }
            }
          }
        }
      }
    }
  },
  "components": {"schemas": {"Count": {"type": "integer", "examples": ["invalid"]}}}
}
''';
      file.writeAsStringSync(original);
      final engine = _ProgressEngine();
      final c = WorkspaceController(
        engine,
        StateLocations(
          config: '${temp.path}/config',
          state: '${temp.path}/state',
          cache: '${temp.path}/cache',
        ),
      );
      Completer<void>? held;
      Future<void>? modal;
      Map<String, dynamic> operation() => Map<String, dynamic>.from(
        (c.projection!['operations'] as List).single,
      );
      Future<void> waitForState(bool Function() ready) async {
        final done = Completer<void>();
        void changed() {
          if (ready() && !done.isCompleted) done.complete();
        }

        c.addListener(changed);
        try {
          changed();
          await runWidgetIo(tester, () => done.future);
        } finally {
          c.removeListener(changed);
        }
      }

      Future<void> openForm(Future<void> Function() show) async {
        final previous = c.form, opened = Completer<void>();
        void changed() {
          if (c.form != null &&
              !identical(c.form, previous) &&
              !opened.isCompleted) {
            opened.complete();
          }
        }

        c.addListener(changed);
        try {
          await runWidgetIo(tester, () async {
            final action = Future<void>.sync(show);
            modal = action;
            unawaited(
              action.then<void>(
                (_) {
                  if (!opened.isCompleted) {
                    opened.completeError(
                      StateError(
                        'The action finished without opening its captured form',
                      ),
                    );
                  }
                },
                onError: (Object error, StackTrace stack) {
                  if (!opened.isCompleted) opened.completeError(error, stack);
                },
              ),
            );
            await opened.future;
          });
        } finally {
          c.removeListener(changed);
        }
        await tester.pumpAndSettle();
      }

      Future<void> cancelForm() async {
        await tester.tap(find.widgetWithText(BusyApiDialogButton, 'Cancel'));
        final action = modal;
        if (action != null) {
          await runWidgetIo(tester, () => action);
        } else {
          await runWidgetIo(tester, c.persist);
        }
        modal = null;
        await tester.pumpAndSettle();
        expect(c.form, isNull);
      }

      Future<FormSession> capturedResponse(BuildContext context) async {
        await openForm(() => editResponse(context, c, operation(), '200'));
        await tester.enterText(
          find.descendant(
            of: find.byType(BusyApiDialogShell),
            matching: find.widgetWithText(TextFormField, 'Description'),
          ),
          'Recovered pending description',
        );
        await runWidgetIo(tester, c.persist);
        final record = Directory(c.recovery.directory)
            .listSync()
            .whereType<File>()
            .where((file) => file.path.endsWith('.json'))
            .map((file) => jsonDecode(file.readAsStringSync()) as Map)
            .singleWhere((record) => record['form'] is Map);
        final restored = FormSession.restore(
          Map<String, dynamic>.from(record['form'] as Map),
        );
        expect(restored.values['description'], 'Recovered pending description');
        expect(restored.target.buffer, c.buffer!.id);
        await cancelForm();
        return restored;
      }

      try {
        await runWidgetIo(tester, () async {
          await c.initialize();
          await c.open(file.path);
          await c.analyse();
          await c.selectObject(operation());
        });
        await tester.pumpWidget(
          ProviderScope(
            overrides: [linuxAccentPlatformProvider.overrideWithValue(false)],
            child: BusyApiApp(controller: c),
          ),
        );
        await tester.pumpAndSettle();
        final context = tester.element(find.byType(WorkspaceScreen));
        // Every production specialized edit caller uses this operation model;
        // native object-page descriptors are used only by moveOperation.
        final model = operation();
        expect(c.scopeSafe(model), isTrue);
        expect(model['authoringContext'], isNotNull);
        expect(
          model['exampleTexts']['200']['application/json'],
          contains('9007199254740993.00'),
        );
        expect(c.checking, isFalse);
        expect(c.checkingSemantics, isFalse);
        expect(
          (c.analysis!['findings'] as List).where(
            (finding) => finding['category'] == 'openapi',
          ),
          isNotEmpty,
        );
        if (scenario == 'unchanged feedback') {
          final feedback = c.analysis, findings = c.analysis!['findings'];
          final before = engine.requests.length;
          await openForm(
            () => editExample(context, c, model, '200', 'application/json'),
          );
          expect(c.analysis, same(feedback));
          expect(c.analysis!['findings'], same(findings));
          expect(
            engine.requests
                .skip(before)
                .where(
                  (request) =>
                      request.method == 'analyse' ||
                      request.method == 'evaluateSchemas',
                ),
            isEmpty,
          );
          expect(
            c.form!.initial['example'],
            model['exampleTexts']['200']['application/json'],
          );
          expect(c.form!.initial['example'], contains('9007199254740993.00'));
          await cancelForm();
          expect(c.analysis, same(feedback));
          expect(c.buffer!.text, original);
        } else if (scenario == 'cross-target flush' ||
            scenario == 'prepared exact example') {
          final input = c.bind(model)..bind('summary', 'Before');
          input.edit('summary', 'Accepted inline');
          c.checkpoint();
          await runWidgetIo(tester, c.persist);
          final generation = c.buffer!.generation;
          final before = engine.requests.length;
          final gate = Completer<void>();
          held = gate;
          engine.entered = Completer<void>();
          engine.release = gate;
          if (scenario == 'cross-target flush') {
            final menu = tester.widget<BusyApiHeaderPopupMenuButton<String>>(
              find.byWidgetPredicate(
                (widget) =>
                    widget is BusyApiHeaderPopupMenuButton<String> &&
                    widget.tooltip == AppLocalizations.of(context)!.sidebarView,
              ),
            );
            final entries = await menu.itemBuilder(context);
            expect(
              entries
                  .whereType<BusyApiPopupMenuItem<String>>()
                  .singleWhere((entry) => entry.value == 'add-operation')
                  .enabled,
              isTrue,
            );
            await tester.runAsync(() async {
              menu.onSelected('add-operation');
            });
            await waitForState(() => c.form?.kind == 'operation.add');
            expect(c.form!.target.pointer, '/info');
          } else {
            await openForm(
              () => editExample(context, c, model, '200', 'application/json'),
            );
            expect(c.form!.initial['example'], contains('9007199254740993.00'));
            expect(
              c.form!.initial['example'],
              model['exampleTexts']['200']['application/json'],
            );
          }
          await runWidgetIo(tester, () => engine.entered!.future);
          final evaluations = engine.requests
              .skip(before)
              .where((request) => request.method == 'evaluateSchemas')
              .toList();
          expect(
            evaluations,
            hasLength(1),
            reason:
                'Only the accepted inline edit owns normal semantic feedback',
          );
          expect(evaluations.single.requestId, startsWith('ui-'));
          expect(gate.isCompleted, isFalse);
          expect(c.checkingSemantics, isTrue);
          expect(c.form!.target.generation, c.buffer!.generation);
          expect(c.buffer!.generation, greaterThan(generation));
          expect(
            (jsonDecode(c.buffer!.text)
                as Map)['paths']['/p']['get']['summary'],
            'Accepted inline',
          );
          expect(c.buffer!.text, contains('9007199254740993.00'));
          await tester.pumpAndSettle();
          await cancelForm();
          gate.complete();
          await waitForState(() => !c.checking && !c.checkingSemantics);
          expect(
            engine.requests
                .skip(before)
                .where((request) => request.method == 'evaluateSchemas'),
            hasLength(1),
          );
          await runWidgetIo(tester, c.undo);
          expect(c.buffer!.text, original);
        } else {
          final restored = await capturedResponse(context);
          final source = c.buffer!, sourceText = c.buffer!.text;
          c.store!.replace(source.id, '$sourceText\n');
          c.store!.undo();
          expect(source.text, sourceText);
          expect(source.generation, isNot(restored.target.generation));
          restored.verify(source, c.root!, restoring: true);
          final verifiedGeneration = source.generation;
          c.form = restored;
          final before = engine.requests.length;
          if (scenario == 'restored generation') {
            await openForm(() => resumeCapturedForm(context, c));
            expect(c.form, isNot(same(restored)));
            expect(c.form!.target.generation, verifiedGeneration);
            expect(
              c.form!.values['description'],
              'Recovered pending description',
            );
            expect(
              engine.requests
                  .skip(before)
                  .where((request) => request.method == 'evaluateSchemas'),
              isEmpty,
            );
            await cancelForm();
          } else {
            final gate = Completer<void>();
            held = gate;
            engine.heldMethod = 'acquireSources';
            engine.entered = Completer<void>();
            engine.release = gate;
            late Future<void> pending;
            await tester.runAsync(() async {
              pending = resumeCapturedForm(context, c);
              pending.ignore();
            });
            await runWidgetIo(tester, () => engine.entered!.future);
            expect(
              engine.requests
                  .skip(before)
                  .where(
                    (request) =>
                        request.method == 'acquireSources' &&
                        request.requestId == null,
                  ),
              isNotEmpty,
              reason:
                  'Hold the actual local preparation, not a background UI job',
            );
            if (scenario == 'late source edit') {
              c.store!.replace(
                source.id,
                sourceText.replaceFirst('Before', 'External accepted edit'),
              );
            } else {
              c.store!.register(
                DocumentBuffer.decode(file.path, utf8.encode(sourceText)),
              );
              expect(c.store!.buffers[source.id], isNot(same(source)));
            }
            gate.complete();
            if (scenario == 'late source edit') {
              await expectLater(
                runWidgetIo(tester, () => pending),
                throwsA(
                  isA<CoreFailure>().having(
                    (failure) => failure.code,
                    'code',
                    'draft.stale',
                  ),
                ),
              );
              expect(c.buffer!.text, contains('External accepted edit'));
            } else {
              await runWidgetIo(tester, () => pending);
              expect(c.buffer!.text, sourceText);
            }
            await tester.pumpAndSettle();
            expect(c.form, same(restored));
            expect(
              c.form!.values['description'],
              'Recovered pending description',
            );
            expect(c.restoringForm, isNull);
            expect(find.byType(BusyApiDialogShell), findsNothing);
            expect(
              engine.requests
                  .skip(before)
                  .where((request) => request.method == 'evaluateSchemas'),
              isEmpty,
            );
          }
        }
        expect(file.readAsStringSync(), original);
        expect(tester.takeException(), isNull);
      } finally {
        final gate = held;
        if (gate != null && !gate.isCompleted) gate.complete();
        await tester.pumpWidget(const SizedBox.shrink());
        await runWidgetIo(tester, c.shutdown);
        c.dispose();
        await tester.runAsync(engine.close);
        temp.deleteSync(recursive: true);
      }
    });
  }

  for (final behavior in ['source', 'failure', 'dispose']) {
    testWidgets(
      'progressive checks $behavior retain the current source and projection owner',
      (tester) async {
        tester.view.physicalSize = const Size(1200, 700);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        final temp = Directory.systemTemp.createTempSync(
          'busyapi-progressive-checks-',
        );
        final file = File('${temp.path}/root.json');
        final value = {
          'openapi': '3.2.1',
          'info': {'title': 'Current', 'version': '1'},
          'paths': {
            '/p': {
              'get': {
                'responses': {
                  '204': {'description': 'Bodyless'},
                },
              },
            },
          },
          'components': {
            'schemas': {
              'Count': {
                'type': 'integer',
                'examples': [1],
              },
            },
          },
        };
        final original = jsonEncode(value);
        file.writeAsStringSync(original);
        final engine = _ProgressEngine();
        final c = WorkspaceController(
          engine,
          StateLocations(
            config: '${temp.path}/config',
            state: '${temp.path}/state',
            cache: '${temp.path}/cache',
          ),
        );
        final key = GlobalKey<SourceEditorState>();
        var disposed = false;
        Completer<void>? held;
        try {
          await tester.runAsync(() async {
            await c.initialize();
            await c.open(file.path);
            await c.analyse();
          });
          c.layoutState['problemCategory'] = 'openapi';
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
                  builder: (_, _) => Row(
                    children: [
                      Expanded(
                        child: SourceEditor(
                          key: key,
                          buffer: c.buffer!,
                          owner: c.project,
                          changes: c,
                          onEdit: c.sourceDelta,
                          onChanged: (text) => c.sourceEdit(c.active!, text),
                          undo: c.undo,
                          redo: c.redo,
                        ),
                      ),
                      SizedBox(
                        width: 360,
                        child: ProblemsPanel(controller: c, reveal: (_) {}),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          );
          if (behavior == 'failure') {
            c.store!.replace(c.buffer!.id, jsonEncode({...value, 'paths': {}}));
            engine.failed = true;
          }
          late Completer<void> gate;
          late Future<void> pending;
          await tester.runAsync(() async {
            engine.entered = Completer<void>();
            gate = Completer<void>();
            held = gate;
            engine.release = gate;
            pending = c.analyse();
            await engine.entered!.future.timeout(const Duration(seconds: 8));
          });
          await tester.pumpAndSettle();
          expect(c.checking, false);
          expect(c.checkingSemantics, true);
          expect(c.scopeSafe(c.projection!['info']), true);
          expect(c.analysis!['categories']['openapi']['complete'], false);
          expect(find.text('Checking…'), findsOneWidget);
          final projection = c.projection;
          if (behavior == 'source') {
            final input = find.descendant(
              of: find.byType(SourceEditor),
              matching: find.byType(EditableText),
            );
            await tester.runAsync(
              () => tester.enterText(
                input,
                original.replaceFirst('Current', 'Edited during evaluation'),
              ),
            );
            expect(
              c.buffer!.text,
              original.replaceFirst('Current', 'Edited during evaluation'),
            );
            expect(c.checkingSemantics, false);
          } else if (behavior == 'failure') {
            expect(c.projection!['operations'], isEmpty);
          } else {
            await tester.pumpWidget(const SizedBox());
            c.dispose();
            disposed = true;
          }
          await tester.runAsync(() async {
            gate.complete();
            await pending.timeout(const Duration(seconds: 8));
          });
          if (behavior == 'failure') {
            await tester.pumpAndSettle();
            expect(c.analysis!['status'], 'incomplete');
            expect(c.projection, same(projection));
            expect(
              c.projection!['operations'],
              isEmpty,
              reason: 'A failed semantic check cannot resurrect an operation deleted from a current structural projection',
            );
            expect(
              find.textContaining('A failed evaluation is not a clean result'),
              findsOneWidget,
            );
            expect(c.scopeSafe(c.projection!['info']), true);
          } else if (behavior == 'source') {
            await tester.pump();
            await tester.runAsync(
              () => c.analyse().timeout(const Duration(seconds: 8)),
            );
            await tester.pumpAndSettle();
            expect(
              c.projection!['info']['value']['title'],
              'Edited during evaluation',
            );
            expect(
              c.buffer!.text,
              original.replaceFirst('Current', 'Edited during evaluation'),
            );
            expect(c.checkingSemantics, false);
          }
          expect(file.readAsStringSync(), original);
          expect(tester.takeException(), isNull);
        } finally {
          await tester.runAsync(() async {
            final gate = held;
            if (gate != null && !gate.isCompleted) gate.complete();
          });
          await tester.pumpWidget(const SizedBox());
          await runWidgetIo(tester, c.shutdown);
          if (!disposed) c.dispose();
          temp.deleteSync(recursive: true);
        }
      },
    );
  }
}
