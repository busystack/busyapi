import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:busystack_git_flutter/busystack_git_flutter.dart' as git;
import 'package:file_selector/file_selector.dart';
import 'package:flutter/widgets.dart';
import 'package:path/path.dart' as p;

import '../app/busyapi_dialogs.dart';
import '../app/busyapi_glyphs.dart';
import '../app/localization.dart';
import '../platform/native_menu_service.dart';
import 'shared_git_localizations.dart';
import 'workspace_controller.dart';

Future<void> showGitWorkspace(
  BuildContext context,
  WorkspaceController controller, {
  git.GitDismissalRegistry? dismissal,
  git.GitClient? client,
}) async {
  final project = controller.project;
  if (project == null || controller.disposed) return;
  final navigation = controller.navigationGeneration;
  final runtime = BusyApiGitRuntime();
  var trusted = false;
  git.RepositoryId? repository;
  BuildContext? workspaceContext;
  bool current() =>
      context.mounted &&
      !controller.disposed &&
      identical(project, controller.project) &&
      controller.navigationGeneration == navigation;
  bool attached() => current() && workspaceContext?.mounted == true;
  bool authorized(git.RepositoryId candidate) =>
      attached() && trusted && candidate == repository;
  late final git.GitHost host;
  final ownedClient = client == null
      ? git.BackgroundGitClient(
          authorize: authorized,
          executable: runtime.executable,
          helperPath: runtime.helper,
          prompts: (prompt, cancellation) async {
            final owner = workspaceContext;
            if (owner == null || !authorized(prompt.repository)) return null;
            return git.presentGitPrompt(
              owner,
              host.present,
              prompt,
              cancellation,
            );
          },
        )
      : null;
  client ??= ownedClient!;
  git.GitSession? session;
  ModalRoute<void>? route;
  VoidCallback? unregister;
  try {
    repository = await client.discover(project.access.boundary);
    if (!context.mounted || !current()) return;
    final l10n = context.l10n;
    final captured = repository;
    if (captured == null || captured.bare) {
      throw CoreFailure('git.repository', l10n.gitNoRepository);
    }
    if (!p.equals(captured.root, project.access.boundary)) {
      throw CoreFailure('git.project', l10n.gitWorkspaceRootRequired);
    }

    final drafts = git.FileGitDraftStore(
      file: (key) async => File(
        p.join(controller.locations.state, 'git-drafts', textIdentity(key)),
      ),
    );
    bool hasEdits() =>
        controller.hasPendingFields ||
        project.store.fileBuffers.any((buffer) => buffer.dirty);
    bool mayReplaceFiles(git.GitMutation mutation) =>
        mutation.replacesWorkingFiles || mutation is git.CommitIndex;
    void notify(String message) {
      final owner = workspaceContext;
      if (owner != null && attached()) {
        git.showGitNotification(owner, message: message);
      }
    }

    host = git.GitHost(
      actionShortcutsEnabled: false,
      presentation: const git.YaruGitPresentation(),
      icons: _icons,
      localize: (message, values) => (context.mounted ? context.l10n : l10n)
          .translateSharedGitMessage(message, values),
      present: _presentGitDialog,
      presentMenu: _presentGitMenu,
      notify: notify,
      drafts: drafts,
      readViewState: (key) async {
        final text = await drafts.read('view:$key');
        return text == null
            ? null
            : Map<String, Object>.from(jsonDecode(text) as Map);
      },
      writeViewState: (key, values) =>
          drafts.write('view:$key', jsonEncode(values)),
      registerDismissalGuard: dismissal?.register,
      chooseDirectory: (_) => getDirectoryPath(initialDirectory: captured.root),
      prepareInspection: (candidate, request) async {
        if (!authorized(candidate)) return false;
        return switch (request.kind) {
          git.GitInspectionKind.workingStatus ||
          git.GitInspectionKind.rebasePlan => !hasEdits(),
          _ => true,
        };
      },
      revokeRepositoryTrust: (candidate) async {
        if (candidate != captured) return;
        trusted = false;
        session?.restrictInspection();
      },
      prepareMutation: (candidate, request) async {
        if (!authorized(candidate)) return false;
        if (request is git.WorktreeMutation &&
            (!p.isWithin(captured.root, p.normalize(request.path)) ||
                (request.destination != null &&
                    !p.isWithin(
                      captured.root,
                      p.normalize(request.destination!),
                    )))) {
          notify(l10n.gitWorkspaceRootRequired);
          return false;
        }
        if (mayReplaceFiles(request) && hasEdits()) {
          notify(l10n.gitDirtyWorktreeBlocked);
          return false;
        }
        return true;
      },
      afterMutation: (candidate, _) async {
        if (candidate == captured && attached()) await controller.pollDisk();
      },
      openDocument: (candidate, path, {snapshot}) async {
        final owner = workspaceContext;
        if (owner == null || !attached() || candidate != captured) return;
        if (snapshot != null) {
          await host.present<void>(
            owner,
            path.display,
            git.GitTextPane(
              label: path.display,
              readOnly: true,
              text: snapshot.text ?? l10n.gitSnapshotUnavailable,
            ),
            expanded: true,
            localizeTitle: false,
          );
          return;
        }
        final relative = path.utf8Path;
        if (relative == null || controller.hasPendingFields) return;
        final file = project.access.pathFor(p.join(captured.root, relative));
        await controller.openFile(Uri.file(file).toString());
      },
    );
    final attachedSession = session = git.GitSession(
      client: client,
      repository: captured,
      host: host,
    );

    unregister = dismissal?.register(() async => !attachedSession.running);
    final dialog = showBusyApiModalDialog<void>(
      context: context,
      barrierDismissible: false,
      onRoutePushed: (value, _) => route = value,
      builder: (context) {
        workspaceContext = context;
        return StatefulBuilder(
          builder: (context, setState) => git.GitHostScope(
            host: host,
            child: git.GitNativeDialog(
              title: context.l10n.gitChanges,
              expanded: true,
              child: ListenableBuilder(
                listenable: attachedSession,
                builder: (context, _) => git.GitWorkspace(
                  session: attachedSession,
                  trusted: trusted,
                  onTrust: () async {
                    final accepted = await git.gitConfirm(
                      context,
                      attachedSession,
                      l10n.gitChanges,
                      l10n.gitTrustExplanation,
                      action: git.GitMessages.trustWorkspace,
                    );
                    if (!accepted || !context.mounted || !attached()) return;
                    setState(() => trusted = true);
                    await attachedSession.refresh();
                  },
                  mayCloseReview: () async => attached(),
                  sidebarHeader: Row(
                    children: [
                      for (final view in git.GitSidebarView.values)
                        Expanded(
                          child: git.GitButton.standard(
                            onPressed: () =>
                                attachedSession.feature.select(view),
                            child: git.GitLabel(
                              view == git.GitSidebarView.commit
                                  ? git.GitMessages.commit
                                  : git.GitMessages.gitLog,
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
    unawaited(attachedSession.start());
    await dialog;
  } finally {
    await route?.completed;
    unregister?.call();
    session?.dispose();
    await ownedClient?.close();
  }
}

Future<T?> _presentGitDialog<T>(
  BuildContext context,
  String title,
  Widget child, {
  bool expanded = false,
}) => showBusyApiModalDialog<T>(
  context: context,
  barrierDismissible: false,
  builder: (_) =>
      git.GitNativeDialog(title: title, expanded: expanded, child: child),
);

Future<String?> _presentGitMenu(
  BuildContext context,
  List<git.GitMenuEntry> entries, {
  Offset? position,
}) async {
  final box = context.findRenderObject();
  if (box is! RenderBox || !box.hasSize) return null;
  final indexed = <git.GitMenuEntry?>[
    for (final entry in entries) ...[if (entry.sectionStart) null, entry],
  ];
  final result = await const NativeMenuService().show(
    session: NativeMenuSession(),
    anchor: position == null
        ? box.localToGlobal(Offset.zero) & box.size
        : position & const Size(1, 1),
    textDirection: Directionality.of(context),
    focusFirst: true,
    entries: [
      for (final entry in indexed)
        if (entry == null)
          const NativeMenuEntry.separator()
        else
          NativeMenuEntry.command(
            label: entry.label,
            enabled: entry.enabled,
            checkable: entry.checked != null,
            selected: entry.checked ?? false,
            mutuallyExclusive: entry.radio,
          ),
    ],
  );
  if (!result.available) {
    throw const git.GitException(git.GitErrorCode.unavailable);
  }
  final index = result.selectedIndex;
  return context.mounted &&
          index != null &&
          index >= 0 &&
          index < indexed.length &&
          indexed[index]?.enabled == true
      ? indexed[index]!.id
      : null;
}

const _icons = {
  git.GitGlyph.repository: BusyApiGlyphs.folder,
  git.GitGlyph.selectCommit: BusyApiGlyphs.documentHistory,
  git.GitGlyph.actions: BusyApiGlyphs.menuVertical,
  git.GitGlyph.copy: BusyApiGlyphs.copy,
  git.GitGlyph.moreHorizontal: BusyApiGlyphs.menuHorizontal,
  git.GitGlyph.options: BusyApiGlyphs.settings,
  git.GitGlyph.back: BusyApiGlyphs.leftArrow,
  git.GitGlyph.branch: BusyApiGlyphs.tree,
  git.GitGlyph.history: BusyApiGlyphs.history,
  git.GitGlyph.refresh: BusyApiGlyphs.refresh,
  git.GitGlyph.more: BusyApiGlyphs.menuVertical,
  git.GitGlyph.expand: BusyApiGlyphs.fullScreen,
  git.GitGlyph.previous: BusyApiGlyphs.leftArrow,
  git.GitGlyph.next: BusyApiGlyphs.rightArrow,
  git.GitGlyph.up: BusyApiGlyphs.upArrow,
  git.GitGlyph.down: BusyApiGlyphs.downArrow,
  git.GitGlyph.search: BusyApiGlyphs.search,
  git.GitGlyph.add: BusyApiGlyphs.add,
  git.GitGlyph.remove: BusyApiGlyphs.thematicBreak,
  git.GitGlyph.check: BusyApiGlyphs.check,
  git.GitGlyph.tag: BusyApiGlyphs.tag,
  git.GitGlyph.error: BusyApiGlyphs.error,
  git.GitGlyph.warning: BusyApiGlyphs.warning,
  git.GitGlyph.close: BusyApiGlyphs.windowClose,
};
