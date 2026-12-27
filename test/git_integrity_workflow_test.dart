import 'dart:async';
import 'dart:io';

import 'package:busyapi/l10n/generated/app_localizations.dart';
import 'package:busyapi/src/app/app_theme.dart';
import 'package:busyapi/src/workspace/git_workspace.dart';
import 'package:busyapi/src/workspace/workspace_controller.dart';
import 'package:busyapi_core/busyapi_core.dart';
import 'package:busystack_git_flutter/busystack_git_flutter.dart' as shared;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../packages/busyapi_core/test/test_support.dart';
import 'widget_io.dart';

void main() {
  for (final scenario in ['stage', 'branches', 'disposed']) {
    testWidgets('Shared Git host preserves BusyAPI ownership for $scenario', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(1400, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      final temp = Directory.systemTemp.createTempSync('busyapi-shared-host-');
      final controller = WorkspaceController(
        EngineProcess(executable: runtimeNode, helper: runtimeHelper),
        StateLocations(
          config: '${temp.path}/.git/ui-config',
          state: '${temp.path}/.git/ui-state',
          cache: '${temp.path}/.git/ui-cache',
        ),
      );
      final file = File('${temp.path}/openapi.yaml');
      const baseline =
          'openapi: 3.2.1\ninfo: {title: BASE, version: "1"}\npaths: {}\n';
      Future<String> fixtureGit(List<String> arguments) async {
        final result = await Process.run(
          '/usr/bin/git',
          arguments,
          workingDirectory: temp.path,
        );
        expect(result.exitCode, 0, reason: '${result.stderr}');
        return result.stdout as String;
      }

      final delayed = _DeferredDiscovery();
      final errors = <Object>[];
      Future<void>? dialog;
      Future<void> waitFor(bool Function() ready) async {
        final clock = Stopwatch()..start();
        while (!ready() &&
            errors.isEmpty &&
            clock.elapsed < const Duration(seconds: 30)) {
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 25)),
          );
          await tester.pump(const Duration(milliseconds: 25));
        }
        expect(errors, isEmpty);
        expect(ready(), isTrue);
      }

      try {
        await tester.runAsync(() async {
          await fixtureGit(['init', '-b', 'main']);
          await fixtureGit(['config', 'user.name', 'BusyAPI Test']);
          await fixtureGit(['config', 'user.email', 'test@example.invalid']);
          await file.writeAsString(baseline);
          await fixtureGit(['add', 'openapi.yaml']);
          await fixtureGit(['commit', '-m', 'base']);
          await fixtureGit(['branch', 'feature']);
          if (scenario == 'stage') {
            await file.writeAsString(baseline.replaceFirst('BASE', 'REVIEWED'));
          }
          await controller.initialize();
          await controller.open(file.path);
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
              body: Builder(
                builder: (context) => TextButton(
                  onPressed: () => dialog = showGitWorkspace(
                    context,
                    controller,
                    client: scenario == 'disposed' ? delayed : null,
                  ).catchError(errors.add),
                  child: const Text('Open Git'),
                ),
              ),
            ),
          ),
        );
        await tester.runAsync(() => tester.tap(find.text('Open Git')));

        if (scenario == 'disposed') {
          expect(delayed.started, isTrue);
          await tester.pumpWidget(const SizedBox.shrink());
          await tester.runAsync(() async {
            delayed.result.complete(
              shared.RepositoryId(
                root: temp.path,
                gitDir: '${temp.path}/.git',
                commonDir: '${temp.path}/.git',
                objectFormat: 'sha1',
              ),
            );
            await dialog;
          });
          expect(errors, isEmpty);
          expect(tester.takeException(), isNull);
          return;
        }

        await waitFor(
          () => find.byType(shared.GitWorkspace).evaluate().isNotEmpty,
        );
        final session = tester
            .widget<shared.GitWorkspace>(find.byType(shared.GitWorkspace))
            .session;
        await waitFor(() => session.snapshot != null);
        expect(find.byType(shared.GitCommitView), findsNothing);
        await tester.tap(find.text('Trust workspace'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Trust workspace').last);
        await waitFor(
          () =>
              find.byType(shared.GitCommitView).evaluate().isNotEmpty &&
              !session.refreshing,
        );

        if (scenario == 'branches') {
          Future<shared.GitOutcome?> switchBranch(String name) {
            final snapshot = session.snapshot!;
            return session.mutate(
              shared.BranchMutation(
                shared.BranchAction.switchBranch,
                name,
                expectedHead: snapshot.head,
                expectedIndex: snapshot.indexToken,
              ),
            );
          }

          await tester.runAsync(() async {
            expect((await switchBranch('feature'))?.completed, isTrue);
            expect(
              (await fixtureGit(['branch', '--show-current'])).trim(),
              'feature',
            );
            controller.sourceEdit(
              Uri.file(file.path).toString(),
              baseline.replaceFirst('BASE', 'DIRTY'),
            );
            expect(await switchBranch('main'), isNull);
            expect(
              (await fixtureGit(['branch', '--show-current'])).trim(),
              'feature',
            );
            expect(file.readAsStringSync(), baseline);
          });
        } else {
          final snapshot = session.snapshot!;
          final path = shared.RepoPath.text('openapi.yaml');
          await tester.runAsync(() async {
            final reviewed = await session.client.content(
              session.repository,
              path,
              const shared.ContentVersion.working(),
            );
            expect(reviewed.text, contains('REVIEWED'));
            await file.writeAsString(
              baseline.replaceFirst('BASE', 'UNREVIEWED'),
            );
            final outcome = await session.mutate(
              shared.StagePaths(
                [path],
                expectedHead: snapshot.head,
                expectedIndex: snapshot.indexToken,
                expectedSnapshot: snapshot.token,
                contentTokens: {path.key: reviewed.token},
              ),
            );
            expect(outcome?.completed, isFalse);
            expect(
              await fixtureGit(['diff', '--cached', '--name-only']),
              isEmpty,
            );
          });
        }
      } finally {
        if (delayed.started && !delayed.result.isCompleted) {
          delayed.result.complete(null);
        }
        await tester.pumpWidget(const SizedBox.shrink());
        await runWidgetIo(tester, controller.shutdown);
        controller.dispose();
        await tester.runAsync(controller.engine.close);
        temp.deleteSync(recursive: true);
      }
    });
  }
}

class _DeferredDiscovery implements shared.GitClient {
  final result = Completer<shared.RepositoryId?>();
  bool started = false;

  @override
  Future<shared.RepositoryId?> discover(
    String localPath, {
    shared.GitCancellation? cancellation,
  }) {
    started = true;
    return result.future;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}
