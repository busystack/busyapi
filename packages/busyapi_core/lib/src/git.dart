import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:busystack_git/busystack_git.dart' as shared;
import 'package:path/path.dart' as p;
import 'package:yaml/yaml.dart';

import 'engine_process.dart';
import 'git_runtime.dart';
import 'model.dart';
import 'project.dart';
import 'storage.dart';

const gitOutputLimitBytes = 32 * 1024 * 1024;

class GitFailure extends CoreFailure {
  GitFailure(super.code, super.message, {this.command, this.exitCode});
  final String? command;
  final int? exitCode;
}

class GitRepositoryInfo {
  const GitRepositoryInfo({
    required this.root,
    required this.gitDirectory,
    required this.commit,
    required this.branch,
    required this.detached,
    required this.bare,
    required this.inProgress,
  });
  final String root, gitDirectory;
  final String? commit;
  bool get unborn => commit == null && branch != null;
  final String? branch;
  final bool detached, bare;
  final String? inProgress;
}

class GitChange {
  const GitChange({
    required this.path,
    required this.index,
    required this.worktree,
    this.originalPath,
    this.untracked = false,
    this.ignored = false,
  });
  final String path, index, worktree;
  final String? originalPath;
  final bool untracked, ignored;
  bool get staged => index != '.' && index != ' ' && index != '?';
  bool get unstaged => worktree != '.' && worktree != ' ' || untracked;
}

class GitStatus {
  const GitStatus({
    required this.commit,
    required this.branch,
    required this.upstream,
    required this.ahead,
    required this.behind,
    required this.changes,
  });
  final String? commit;
  bool get unborn => commit == null && branch != null;
  final String? branch, upstream;
  final int ahead, behind;
  final List<GitChange> changes;
  bool get clean => changes.where((value) => !value.ignored).isEmpty;
}

class GitCommit {
  const GitCommit({
    required this.id,
    required this.parents,
    required this.author,
    required this.email,
    required this.timestamp,
    required this.subject,
  });
  final String id, author, email, timestamp, subject;
  final List<String> parents;
}

enum GitPullStrategy { fastForwardOnly, merge, rebase }

class _GitResult {
  const _GitResult(this.exitCode, this.stdout, this.stderr);
  final int exitCode;
  final Uint8List stdout, stderr;
  String get out => utf8.decode(stdout, allowMalformed: true);
}

/// Immutable bytes displayed by one repository/path/mode review. Only its
/// originating repository can stage it; a staged-only review never authorizes
/// a working-tree update.
class GitFileReview {
  GitFileReview._(
    this._owner,
    this.path,
    this.staged,
    this.diff,
    this._bytes,
    this._mode,
    this._indexPath,
    this._index,
    this._head,
    this._stagedBytes,
    this._stagedMode,
    this.stagingReady,
  );
  final GitRepository _owner;
  final String path, diff, _indexPath, _head;
  final bool staged;
  final Uint8List? _bytes, _index;
  final int? _mode;
  final Uint8List? _stagedBytes;
  final String _stagedMode;
  final bool stagingReady;
  String? get worktreeIdentity =>
      _bytes == null ? null : contentIdentity(_bytes);
}

class GitRepository {
  GitRepository._(
    this.info,
    this.executable,
    this._trusted,
    this._repository,
    this._engine,
  );
  final shared.RepositoryId _repository;
  final shared.GitEngine _engine;
  final GitRepositoryInfo info;
  final String executable;

  /// Local synchronization observer; no observer is installed by the UI.
  Future<void> Function(String phase)? onPhase;
  bool _trusted;
  bool get trusted => _trusted;
  void trust() => _trusted = true;

  /// An explicit clone does not trust repository hooks, filters or submodules.
  /// Caller owns a new private stage and publishes it only after inspection.
  static Future<({String version, String? commit})> cloneIntoStage(
    String source,
    String stage, {
    RunCancellation? cancellation,
    String? sourceDirectory,
  }) async {
    final parsed = Uri.tryParse(source);
    if (source.isNotEmpty &&
        !source.startsWith('-') &&
        parsed != null &&
        !parsed.hasScheme &&
        (!source.contains(':') ||
            source.startsWith('./') ||
            source.startsWith('../') ||
            p.isAbsolute(source))) {
      final local = p.normalize(p.join(sourceDirectory ?? p.current, source));
      source = Uri.file(local).toString().replaceAll('::', '%3A%3A');
    }
    final uri = Uri.tryParse(source);
    if (source.isEmpty ||
        source.startsWith('-') ||
        source.contains(RegExp(r'[\x00\r\n]')) ||
        RegExp(r'^[A-Za-z][A-Za-z0-9+.-]*::').hasMatch(source) ||
        uri != null &&
            uri.hasScheme &&
            !['http', 'https', 'ssh', 'file'].contains(uri.scheme) ||
        uri != null &&
            (uri.userInfo.contains(':') || uri.hasQuery || uri.hasFragment) ||
        uri != null &&
            ['http', 'https'].contains(uri.scheme) &&
            (uri.userInfo.isNotEmpty || uri.hasQuery || uri.hasFragment)) {
      throw GitFailure(
        'git.clone.source',
        'Choose a local path or a supported credential-free Git transport',
      );
    }
    final runtime = BusyApiGitRuntime();
    final process = shared.ProcessGitRunner(
      executable: runtime.executable,
      helperPath: runtime.helper,
    );
    final engine = shared.GitEngine(runner: _PrivateCloneRunner(process));
    return _gitCall(cancellation, (token) async {
      final version = await process.verify();
      final outcome = await engine.create(
        shared.CloneRepository(source, stage),
        cancellation: token,
      );
      final repository = outcome.repository;
      if (outcome.phase != shared.GitOperationPhase.completed ||
          repository == null ||
          !p.equals(repository.root, stage)) {
        throw outcome.error ??
            const shared.GitException(shared.GitErrorCode.unsafePath);
      }
      final snapshot = await engine.status(repository, cancellation: token);
      return (version: 'git version $version', commit: snapshot.head?.value);
    });
  }

  static Future<GitRepository?> discover(
    String workspace, {
    String? executable,
    bool trusted = false,
    RunCancellation? cancellation,
  }) async {
    final runtime = BusyApiGitRuntime(executable: executable);
    executable = runtime.executable;
    final runner = shared.ProcessGitRunner(
      executable: executable,
      helperPath: runtime.helper,
    );
    GitRepository? adapter;
    final engine = shared.GitEngine(
      runner: runner,
      authorize: (_) => adapter?.trusted ?? false,
    );
    final repository = await _gitCall(
      cancellation,
      (token) => engine.discover(workspace, cancellation: token),
    );
    if (repository == null || repository.bare) return null;
    final rootPath = repository.root;
    final commit = await _head(executable, rootPath, cancellation);
    final branchResult = await _runStatic(
      executable,
      rootPath,
      const ['symbolic-ref', '--quiet', '--short', 'HEAD'],
      readOnly: true,
      allowFailure: true,
      cancellation: cancellation,
    );
    String? progress;
    for (final candidate in const [
      ('MERGE_HEAD', 'merge'),
      ('REBASE_HEAD', 'rebase'),
      ('CHERRY_PICK_HEAD', 'cherry-pick'),
    ]) {
      final result = await _runStatic(
        executable,
        rootPath,
        ['rev-parse', '--verify', '--quiet', candidate.$1],
        readOnly: true,
        allowFailure: true,
        cancellation: cancellation,
      );
      if (result.exitCode == 0) {
        progress = candidate.$2;
        break;
      }
    }
    return adapter = GitRepository._(
      GitRepositoryInfo(
        root: rootPath,
        gitDirectory: repository.gitDir,
        commit: commit,
        branch: branchResult.exitCode == 0
            ? branchResult.out.trimRight()
            : null,
        detached: branchResult.exitCode != 0,
        bare: repository.bare,
        inProgress: progress,
      ),
      executable,
      trusted,
      repository,
      engine,
    );
  }

  static Future<String?> _head(
    String executable,
    String root,
    RunCancellation? cancellation,
  ) async {
    final result = await _runStatic(
      executable,
      root,
      const ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
      readOnly: true,
      allowFailure: true,
      cancellation: cancellation,
    );
    if (result.exitCode == 0 &&
        RegExp(r'^[0-9a-f]{40,64}$').hasMatch(result.out.trim()))
      return result.out.trim();
    if (result.exitCode == 1) {
      final symbolic = await _runStatic(
        executable,
        root,
        const ['symbolic-ref', '--quiet', 'HEAD'],
        readOnly: true,
        allowFailure: true,
        cancellation: cancellation,
      );
      if (symbolic.exitCode == 0 &&
          symbolic.out.trim().startsWith('refs/heads/')) {
        final ref = await _runStatic(
          executable,
          root,
          ['show-ref', '--verify', '--quiet', symbolic.out.trim()],
          readOnly: true,
          allowFailure: true,
          cancellation: cancellation,
        );
        if (ref.exitCode == 1)
          return null; // Exactly an absent symbolic branch.
      }
    }
    throw GitFailure(
      'git.head',
      'Cannot read the repository HEAD',
      exitCode: result.exitCode,
    );
  }

  Future<GitStatus> status({RunCancellation? cancellation}) async {
    final snapshot = await _snapshot(cancellation);
    await onPhase?.call('status:captured');
    return GitStatus(
      commit: snapshot.head?.value,
      branch: snapshot.branch,
      upstream: snapshot.upstream,
      ahead: snapshot.ahead,
      behind: snapshot.behind,
      changes: List.unmodifiable([
        for (final change in snapshot.changes)
          GitChange(
            path: change.path.display,
            originalPath: change.originalPath?.display,
            index: change.index,
            worktree: change.worktree,
            untracked: change.untracked,
            ignored: change.ignored,
          ),
      ]),
    );
  }

  Future<shared.GitSnapshot> _snapshot(RunCancellation? cancellation) =>
      _gitCall(
        cancellation,
        (token) => _engine.status(
          _repository,
          cancellation: token,
          policy: trusted
              ? shared.GitReadPolicy.authorized
              : shared.GitReadPolicy.restricted,
        ),
      );

  Future<shared.GitOutcome> _mutate(
    shared.GitMutation request,
    RunCancellation? cancellation,
  ) => _gitCall(cancellation, (token) async {
    final outcome = await _engine.mutate(
      _repository,
      request,
      cancellation: token,
    );
    if (!outcome.completed) {
      throw outcome.error ??
          const shared.GitException(shared.GitErrorCode.commandFailed);
    }
    return outcome;
  });

  Future<String> diff({
    bool staged = false,
    List<String> paths = const [],
    RunCancellation? cancellation,
  }) async {
    for (final path in paths) _path(path);
    final head = staged
        ? await _head(executable, info.root, cancellation)
        : null;
    final comparison = shared.GitDiffSpec(
      staged
          ? head == null
                ? const shared.ContentVersion.absent()
                : shared.ContentVersion(
                    shared.ContentKind.commit,
                    revision: shared.GitOid(head),
                  )
          : const shared.ContentVersion.index(),
      staged
          ? const shared.ContentVersion.index()
          : const shared.ContentVersion.working(),
      paths: paths.map(shared.RepoPath.text).toList(),
    );
    final patch = await _gitCall(
      cancellation,
      (token) => _engine.patch(_repository, comparison, cancellation: token),
    );
    return utf8.decode(patch.bytes, allowMalformed: true);
  }

  Future<void> stageShown(
    String relativePath,
    String expectedIdentity, {
    RunCancellation? cancellation,
  }) async {
    _requireTrust();
    final review = await reviewFile(relativePath, cancellation: cancellation);
    if (review._bytes == null) {
      throw GitFailure(
        'git.path',
        'Only the reviewed regular file can be staged',
      );
    }
    if (review.worktreeIdentity != expectedIdentity) {
      throw GitFailure(
        'git.source.changed',
        'Save and review the current file before staging; disk no longer matches the shown source',
      );
    }
    await stageReview(review, cancellation: cancellation);
  }

  Future<Uint8List?> _indexBytes(String path) async {
    final type = await FileSystemEntity.type(path, followLinks: false);
    if (type == FileSystemEntityType.notFound) return null;
    if (type != FileSystemEntityType.file ||
        (await File(path).length()) > gitOutputLimitBytes)
      throw GitFailure(
        'git.index',
        'The Git index is not a bounded regular file',
      );
    return File(path).readAsBytes();
  }

  Future<String> _reviewHead(RunCancellation? cancellation) async {
    final commit = await _head(executable, info.root, cancellation);
    final branch = await _command(
      ['symbolic-ref', '--quiet', 'HEAD'],
      readOnly: true,
      allowFailure: true,
      cancellation: cancellation,
    );
    return '$commit:${branch.out.trim()}';
  }

  Future<(Uint8List?, int?)> _worktree(String relative) async {
    final path = _path(relative),
        type = await FileSystemEntity.type(path, followLinks: false);
    if (type == FileSystemEntityType.notFound) return (null, null);
    if (type != FileSystemEntityType.file)
      throw GitFailure(
        'git.path',
        'Review requires a regular file or its deletion',
      );
    final access = await ProjectAccess.open(info.root);
    try {
      return (
        Uint8List.fromList(await access.read(path)),
        await access.mode(path),
      );
    } finally {
      access.close();
    }
  }

  static bool _sameBytes(Uint8List? a, Uint8List? b) => a == null || b == null
      ? a == b
      : contentIdentity(a) == contentIdentity(b);

  Future<bool> _reviewCurrent(
    GitFileReview review,
    RunCancellation? cancellation,
  ) async {
    if (!identical(review._owner, this) ||
        await _reviewHead(cancellation) != review._head ||
        !_sameBytes(await _indexBytes(review._indexPath), review._index))
      return false;
    final current = await _worktree(review.path);
    return _sameBytes(current.$1, review._bytes) && current.$2 == review._mode;
  }

  Future<GitFileReview> reviewFile(
    String path, {
    bool staged = false,
    RunCancellation? cancellation,
  }) async {
    _path(path);
    final indexPath = (await _command(
      ['rev-parse', '--path-format=absolute', '--git-path', 'index'],
      readOnly: true,
      cancellation: cancellation,
    )).out.trim();
    final index = await _indexBytes(indexPath),
        head = await _reviewHead(cancellation),
        working = await _worktree(path);
    final entry = await _command(
      ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', path],
      readOnly: true,
      cancellation: cancellation,
    );
    int? indexMode;
    Uint8List? indexSource;
    if (entry.stdout.isNotEmpty) {
      final match = RegExp(r'^(100644|100755) ([0-9a-f]{40,64}) 0\t')
          .firstMatch(entry.out);
      if (match == null || entry.out.substring(match.end) != '$path\u0000')
        throw GitFailure(
          'git.index',
          'Resolve this non-regular or conflicted index entry before reviewing',
        );
      indexMode = int.parse(match.group(1)!, radix: 8) & 511;
      indexSource = (await _command(
        ['cat-file', 'blob', match.group(2)!],
        readOnly: true,
        cancellation: cancellation,
      )).stdout;
    }
    var before = indexSource, beforeMode = indexMode, after = working.$1;
    var stagedMode = working.$2 != null && working.$2! & 0x40 != 0
        ? '100755'
        : '100644';
    int? afterMode = working.$2 == null
        ? null
        : working.$2! & 0x40 != 0
        ? 493
        : 420;
    if (staged) {
      after = indexSource;
      afterMode = indexMode;
      final commit = await _head(executable, info.root, cancellation);
      before = null;
      beforeMode = null;
      if (commit != null) {
        final old = await _command(
          ['--literal-pathspecs', 'ls-tree', '-z', commit, '--', path],
          readOnly: true,
          cancellation: cancellation,
        );
        if (old.stdout.isNotEmpty) {
          final match = RegExp(r'^(100644|100755) blob ([0-9a-f]{40,64})\t')
              .firstMatch(old.out);
          if (match == null || old.out.substring(match.end) != '$path\u0000')
            throw GitFailure(
              'git.path',
              'Review requires a regular historical file',
            );
          before = (await _command(
            ['cat-file', 'blob', match.group(2)!],
            readOnly: true,
            cancellation: cancellation,
          )).stdout;
          beforeMode = int.parse(match.group(1)!, radix: 8) & 511;
        }
      }
    }
    final directory = await Directory.systemTemp.createTemp(
      'busyapi-git-review-',
    );
    String diff;
    try {
      privatePermissions(directory.path, 448);
      if (_trusted && !staged && after != null) {
        final objects = p.join(directory.path, 'objects');
        await Directory(objects).create();
        final hash = (await _command(
          ['hash-object', '-w', '--path=$path', '--stdin'],
          input: after,
          objectDirectory: objects,
          cancellation: cancellation,
        )).out.trim();
        if (!RegExp(r'^[0-9a-f]{40,64}$').hasMatch(hash))
          throw GitFailure(
            'git.protocol',
            'Git returned an invalid review blob',
          );
        after = (await _command(
          ['cat-file', 'blob', hash],
          objectDirectory: objects,
          readOnly: true,
          cancellation: cancellation,
        )).stdout;
        final fileMode =
            (await _command(
              ['config', '--bool', 'core.fileMode'],
              readOnly: true,
              allowFailure: true,
              cancellation: cancellation,
            )).out.trim() !=
            'false';
        if (!fileMode) stagedMode = indexMode == 493 ? '100755' : '100644';
        afterMode = stagedMode == '100755' ? 493 : 420;
      }
      Future<String> source(String prefix, Uint8List? bytes, int? mode) async {
        if (bytes == null) return '/dev/null';
        final relative = p.join(prefix, path),
            file = File(p.join(directory.path, relative));
        await file.parent.create(recursive: true);
        await file.writeAsBytes(bytes);
        privatePermissions(file.path, mode == 493 ? 493 : 420);
        return relative;
      }

      final a = await source('a', before, beforeMode),
          b = await source('b', after, afterMode);
      await onPhase?.call('review:captured');
      final result = await _runStatic(
        executable,
        directory.path,
        [
          'diff',
          '--no-index',
          '--binary',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--no-prefix',
          '--',
          a,
          b,
        ],
        readOnly: true,
        allowFailure: true,
        cancellation: cancellation,
      );
      if (result.exitCode > 1)
        throw GitFailure('git.diff', 'Captured file diff failed');
      diff = result.out;
    } finally {
      await directory.delete(recursive: true);
    }
    final review = GitFileReview._(
      this,
      path,
      staged,
      diff,
      working.$1,
      working.$2,
      indexPath,
      index,
      head,
      after,
      stagedMode,
      _trusted && !staged,
    );
    if (!await _reviewCurrent(review, cancellation))
      throw GitFailure(
        'git.source.changed',
        'The review inputs changed during capture; review the current file again',
      );
    return review;
  }

  Future<void> stageReview(
    GitFileReview review, {
    RunCancellation? cancellation,
  }) async {
    _requireTrust();
    if (!identical(review._owner, this) ||
        review.staged ||
        !review.stagingReady)
      throw GitFailure(
        'git.review',
        'Choose this repository’s working-tree review before staging',
      );
    final lock = File('${review._indexPath}.lock');
    await lock.create(exclusive: true);
    Directory? directory;
    var published = false;
    try {
      directory = await Directory.systemTemp.createTemp('busyapi-git-index-');
      privatePermissions(directory.path, 448);
      if (!await _reviewCurrent(review, cancellation))
        throw GitFailure(
          'git.source.changed',
          'Disk or index changed since review; review the current file again',
        );
      // Everything below consumes captured bytes. Later worktree writes cannot
      // change the blob Git cleans or the index entry that is published.
      await onPhase?.call('stage:captured');
      final indexFile = p.join(directory.path, 'index');
      if (review._index != null) {
        await File(indexFile).writeAsBytes(review._index);
      } else {
        await _command(
          ['read-tree', '--empty'],
          indexFile: indexFile,
          cancellation: cancellation,
        );
      }
      if (review._bytes == null) {
        await _command(
          [
            '--literal-pathspecs',
            'update-index',
            '--force-remove',
            '--',
            review.path,
          ],
          indexFile: indexFile,
          cancellation: cancellation,
        );
      } else {
        final hash = (await _command(
          ['hash-object', '-w', '--no-filters', '--stdin'],
          input: review._stagedBytes,
          cancellation: cancellation,
        )).out.trim();
        if (!RegExp(r'^[0-9a-f]{40,64}$').hasMatch(hash))
          throw GitFailure(
            'git.protocol',
            'Git returned an invalid staged blob',
          );
        await _command(
          ['update-index', '--add', '-z', '--index-info'],
          indexFile: indexFile,
          input: Uint8List.fromList(
            utf8.encode('${review._stagedMode} $hash\t${review.path}\u0000'),
          ),
          cancellation: cancellation,
        );
      }
      if (await _reviewHead(cancellation) != review._head ||
          !_sameBytes(await _indexBytes(review._indexPath), review._index))
        throw GitFailure(
          'git.source.changed',
          'The reviewed index or branch changed before staging',
        );
      cancellation?.throwIfCancelled();
      await lock.writeAsBytes(await File(indexFile).readAsBytes(), flush: true);
      cancellation?.throwIfCancelled();
      privatePermissions(
        lock.path,
        await File(review._indexPath).exists()
            ? (await File(review._indexPath).stat()).mode & 511
            : 420,
      );
      await lock.rename(review._indexPath);
      published = true;
    } finally {
      if (!published && await lock.exists()) await lock.delete();
      await directory?.delete(recursive: true);
    }
  }

  Future<void> stagePaths(
    List<String> paths, {
    RunCancellation? cancellation,
  }) => _changeStage(paths, cancellation, unstage: false);

  Future<void> unstage(List<String> paths, {RunCancellation? cancellation}) =>
      _changeStage(paths, cancellation, unstage: true);

  Future<void> _changeStage(
    List<String> paths,
    RunCancellation? cancellation, {
    required bool unstage,
  }) async {
    _requireTrust();
    if (paths.isEmpty) return;
    for (final path in paths) _path(path);
    final snapshot = await _snapshot(cancellation);
    await _mutate(
      shared.StagePaths(
        paths.map(shared.RepoPath.text).toList(),
        unstage: unstage,
        expectedHead: snapshot.head,
        expectedIndex: snapshot.indexToken,
        expectedSnapshot: snapshot.token,
      ),
      cancellation,
    );
  }

  Future<String> commit(String message, {RunCancellation? cancellation}) async {
    _requireTrust();
    if (message.trim().isEmpty ||
        message.length > 1024 * 1024 ||
        message.contains('\u0000')) {
      throw GitFailure('git.commit.message', 'Enter a bounded commit message');
    }
    final snapshot = await _snapshot(cancellation);
    final outcome = await _mutate(
      shared.CommitIndex(
        message,
        expectedHead: snapshot.head,
        expectedIndex: snapshot.indexToken,
      ),
      cancellation,
    );
    return outcome.createdCommit?.value ??
        (throw GitFailure(
          'git.protocol',
          'Git did not return the created commit',
        ));
  }

  Future<List<String>> branches({RunCancellation? cancellation}) async {
    final refs = await _gitCall(
      cancellation,
      (_) => _engine.references(_repository),
    );
    cancellation?.throwIfCancelled();
    return [
      for (final ref in refs)
        if (ref.name.startsWith('refs/heads/')) ref.shortName,
    ];
  }

  Future<void> createBranch(
    String name, {
    bool hasUnsavedBuffers = false,
    RunCancellation? cancellation,
  }) => _checkout(name, hasUnsavedBuffers, cancellation, create: true);

  Future<void> switchBranch(
    String name, {
    bool hasUnsavedBuffers = false,
    RunCancellation? cancellation,
  }) => _checkout(name, hasUnsavedBuffers, cancellation, create: false);

  Future<void> _checkout(
    String name,
    bool hasUnsavedBuffers,
    RunCancellation? cancellation, {
    required bool create,
  }) async {
    _requireTrust();
    final snapshot = await _checkoutSnapshot(hasUnsavedBuffers, cancellation);
    await _mutate(
      shared.BranchMutation(
        create ? shared.BranchAction.create : shared.BranchAction.switchBranch,
        name,
        start: create ? snapshot.head : null,
        switchAfterCreate: create,
        expectedHead: snapshot.head,
        expectedIndex: snapshot.indexToken,
      ),
      cancellation,
    );
  }

  Future<shared.GitSnapshot> _checkoutSnapshot(
    bool hasUnsavedBuffers,
    RunCancellation? cancellation,
  ) async {
    if (hasUnsavedBuffers) {
      throw GitFailure(
        'git.unsaved',
        'Save or discard editor buffers and request drafts before changing the checkout',
      );
    }
    final snapshot = await _snapshot(cancellation);
    if (snapshot.changes.any((change) => !change.ignored)) {
      throw GitFailure(
        'git.dirty',
        'Save, stage or discard working-tree changes before changing the checkout',
      );
    }
    return snapshot;
  }

  Future<List<GitCommit>> history({
    int limit = 100,
    RunCancellation? cancellation,
  }) async {
    if (limit < 1 || limit > 1000)
      throw GitFailure(
        'git.history.limit',
        'History limit must be between 1 and 1000',
      );
    final tip = await _head(executable, info.root, cancellation);
    if (tip == null) return const [];
    final commits = <GitCommit>[];
    String? anchor;
    while (commits.length < limit) {
      final remaining = limit - commits.length;
      final page = await _gitCall(
        cancellation,
        (token) => _engine.history(
          _repository,
          filter: shared.HistoryFilter(reference: tip),
          offset: commits.length,
          limit: remaining > 300 ? 300 : remaining,
          anchor: anchor,
          cancellation: token,
        ),
      );
      commits.addAll(
        page.commits.map(
          (commit) => GitCommit(
            id: commit.oid.value,
            parents: commit.parents.map((parent) => parent.value).toList(),
            author: commit.author,
            email: commit.email,
            timestamp: commit.date.toIso8601String(),
            subject: commit.subject,
          ),
        ),
      );
      anchor = page.anchor;
      if (!page.hasMore) break;
    }
    return commits;
  }

  Future<void> fetch({String? remote, RunCancellation? cancellation}) async {
    _requireTrust();
    final snapshot = await _snapshot(cancellation);
    final target = _remoteTarget(snapshot, remote: remote);
    await _mutate(
      shared.FetchRemote(
        target.remote,
        expectedHead: snapshot.head,
        expectedIndex: snapshot.indexToken,
      ),
      cancellation,
    );
  }

  Future<void> pull(
    GitPullStrategy strategy, {
    String? remote,
    String? branch,
    bool hasUnsavedBuffers = false,
    RunCancellation? cancellation,
  }) async {
    _requireTrust();
    final snapshot = await _checkoutSnapshot(hasUnsavedBuffers, cancellation);
    final target = _remoteTarget(snapshot, remote: remote, branch: branch);
    await _mutate(
      shared.PullRemote(
        target.remote,
        target.branch ?? (throw GitFailure('git.branch', 'Choose a branch')),
        shared.PullStrategy.values.byName(strategy.name),
        expectedHead: snapshot.head,
        expectedIndex: snapshot.indexToken,
      ),
      cancellation,
    );
  }

  Future<void> push({
    String? remote,
    String? branch,
    RunCancellation? cancellation,
  }) async {
    _requireTrust();
    final snapshot = await _snapshot(cancellation);
    final target = _remoteTarget(snapshot, remote: remote, branch: branch);
    final destination =
        target.branch ?? (throw GitFailure('git.branch', 'Choose a branch'));
    final review = await _gitCall(
      cancellation,
      (token) => _engine.inspect(
        _repository,
        shared.GitInspection(
          shared.GitInspectionKind.pushReview,
          remote: target.remote,
          destination: 'refs/heads/$destination',
          revision: snapshot.head,
        ),
        cancellation: token,
      ),
    );
    await _mutate(
      shared.PushReviewed(
        review['token'] as String,
        expectedHead: snapshot.head,
        expectedIndex: snapshot.indexToken,
      ),
      cancellation,
    );
  }

  ({String remote, String? branch}) _remoteTarget(
    shared.GitSnapshot snapshot, {
    String? remote,
    String? branch,
  }) {
    final upstream = snapshot.upstream;
    final slash = upstream?.indexOf('/') ?? -1;
    final trackingRemote = slash > 0 ? upstream!.substring(0, slash) : null;
    final trackingBranch = slash > 0 ? upstream!.substring(slash + 1) : null;
    return (
      remote: remote ?? trackingRemote ?? 'origin',
      branch:
          branch ??
          (remote == null || remote == trackingRemote
              ? trackingBranch
              : null) ??
          snapshot.branch,
    );
  }

  Future<String> resolveRevision(
    String revision, {
    RunCancellation? cancellation,
  }) async {
    if (revision.isEmpty ||
        revision.length > 4096 ||
        revision.contains('\u0000'))
      throw GitFailure('git.revision', 'Choose a bounded revision');
    if (RegExp(r'^HEAD(?:$|[~^])').hasMatch(revision) &&
        await _head(executable, info.root, cancellation) == null) {
      throw GitFailure(
        'git.baseline.missing',
        'This repository has no commits yet; a historical comparison needs an existing baseline',
      );
    }
    final result = await _command(
      ['rev-parse', '--verify', '--end-of-options', '$revision^{commit}'],
      readOnly: true,
      cancellation: cancellation,
    );
    final value = result.out.trim();
    if (!RegExp(r'^[0-9a-f]{40,64}$').hasMatch(value))
      throw GitFailure(
        'git.protocol',
        'Git returned an invalid commit identity',
      );
    return value;
  }

  Future<String> mergeBase(
    String left,
    String right, {
    RunCancellation? cancellation,
  }) async {
    final a = await resolveRevision(left, cancellation: cancellation),
        b = await resolveRevision(right, cancellation: cancellation);
    final result = await _command(
      ['merge-base', a, b],
      readOnly: true,
      cancellation: cancellation,
    );
    final value = result.out.trim();
    if (!RegExp(r'^[0-9a-f]{40,64}$').hasMatch(value))
      throw GitFailure(
        'git.merge-base',
        'The selected revisions have no merge base',
      );
    return value;
  }

  Future<GitHistoricalSnapshot> historicalSnapshot({
    required String revision,
    required String projectBoundary,
    required String rootPath,
    required EngineProcess engine,
    RunCancellation? cancellation,
    void Function(String path, int bytes)? onBlobRead,
  }) async {
    final commit = await resolveRevision(revision, cancellation: cancellation);
    final boundary = p.normalize(p.absolute(projectBoundary));
    if (boundary != info.root && !p.isWithin(info.root, boundary))
      throw GitFailure(
        'git.project',
        'Project boundary is outside this repository',
      );
    final projectPrefix = p.relative(boundary, from: info.root) == '.'
        ? ''
        : p.posix.joinAll(p.split(p.relative(boundary, from: info.root)));
    final rootRelative = p.posix.joinAll(p.split(p.normalize(rootPath)));
    if (p.isAbsolute(rootPath) || rootRelative.startsWith('../'))
      throw GitFailure('git.path', 'Historical root must be project-relative');
    final resources = <String, Map<String, Object?>>{};
    Map<String, Object?>? configuration;
    var bytes = 0;
    final clock = Stopwatch()..start();
    final wantedRoot = projectPrefix.isEmpty
        ? rootRelative
        : '$projectPrefix/$rootRelative';
    Future<Map<String, Object?>?> read(
      String path, {
      bool manifest = false,
    }) async {
      cancellation?.throwIfCancelled();
      if (clock.elapsed > const Duration(minutes: 2))
        throw GitFailure(
          'limit.git.snapshot',
          'Historical graph collection exceeded its time budget',
        );
      // Look up only an acquired graph resource. Neither enumerate the tree nor
      // read unrelated blobs; immutable object IDs close subsequent path races.
      final entry = await _command(
        ['--literal-pathspecs', 'ls-tree', '-z', commit, '--', path],
        readOnly: true,
        cancellation: cancellation,
      );
      if (entry.stdout.isEmpty) return null;
      final record = utf8.decode(entry.stdout, allowMalformed: false);
      final match = RegExp(r'^100(?:644|755) blob ([0-9a-f]{40,64})\t')
          .firstMatch(record);
      if (match == null || record.substring(match.end) != '$path\u0000')
        throw GitFailure(
          'git.historical.resource',
          'A historical dependency is not a regular blob',
        );
      final object = match.group(1)!;
      final size = await _command(
        ['cat-file', '-s', object],
        readOnly: true,
        cancellation: cancellation,
      );
      final length = int.tryParse(size.out.trim());
      if (length == null || length > (manifest ? 65536 : 16 * 1024 * 1024))
        throw GitFailure(
          'limit.git.snapshot',
          'An acquired historical resource exceeds its byte budget',
        );
      final result = await _command(
        ['cat-file', 'blob', object],
        readOnly: true,
        cancellation: cancellation,
      );
      bytes += result.stdout.length;
      onBlobRead?.call(path, result.stdout.length);
      if (bytes > 48 * 1024 * 1024)
        throw GitFailure(
          'limit.git.snapshot',
          'Historical project exceeds the 48 MiB snapshot budget',
        );
      String text;
      final hasBom =
          result.stdout.length >= 3 &&
          result.stdout[0] == 239 &&
          result.stdout[1] == 187 &&
          result.stdout[2] == 191;
      try {
        text = utf8.decode(result.stdout, allowMalformed: false);
      } on FormatException {
        throw GitFailure(
          'git.historical.encoding',
          'A historical contract dependency is not UTF-8',
        );
      }
      final absolute = p.normalize(
            p.joinAll([info.root, ...p.posix.split(path)]),
          ),
          id = Uri.file(absolute).toString();
      return <String, Object?>{
        'id': id,
        'text': text,
        'generation': 0,
        'hasBom': hasBom,
        'identity': contentIdentity(result.stdout),
      };
    }

    configuration = await read(
      projectPrefix.isEmpty ? 'busyapi.yaml' : '$projectPrefix/busyapi.yaml',
      manifest: true,
    );
    final mappings = <String, String>{};
    if (configuration != null) {
      final Object? parsed;
      try {
        parsed = loadYaml(configuration['text'] as String);
      } on Object {
        throw GitFailure(
          'manifest.syntax',
          'Historical project configuration has invalid YAML syntax',
        );
      }
      if (parsed is! YamlMap || parsed['version'] != 1)
        throw GitFailure(
          'manifest.version',
          'Historical project configuration is invalid',
        );
      final raw = parsed['resourceMappings'];
      if (raw != null) {
        if (raw is! YamlMap ||
            raw.length > 256 ||
            raw.entries.any(
              (entry) => entry.key is! String || entry.value is! String,
            ))
          throw GitFailure(
            'resource.configuration',
            'Historical resource mappings must be bounded string mappings',
          );
        final keys = raw.keys.cast<String>().toList();
        final normalized = await engine.request('normalizeResourceUris', {
          'base': configuration['id'],
          'values': keys,
        });
        if (normalized['version'] != 1 ||
            normalized['uris'] is! List ||
            (normalized['uris'] as List).length != keys.length)
          throw GitFailure(
            'git.protocol',
            'Invalid historical resource identity projection',
          );
        for (var i = 0; i < keys.length; i++) {
          final path = p.normalize(p.join(boundary, raw[keys[i]] as String));
          if (!p.isWithin(boundary, path))
            throw GitFailure(
              'resource.unavailable',
              'Historical mapping needs an attributable resource inside the selected tree',
            );
          final identity = (normalized['uris'] as List)[i] as String;
          final id = Uri.file(path).toString();
          if (mappings.containsKey(identity) && mappings[identity] != id)
            throw GitFailure(
              'resource.collision',
              'Historical resource mappings are ambiguous',
            );
          mappings[identity] = id;
        }
      }
    }
    final rootId = Uri.file(
      p.normalize(p.joinAll([info.root, ...p.posix.split(wantedRoot)])),
    ).toString();
    final root = await read(wantedRoot);
    if (root == null)
      throw GitFailure(
        'git.historical.root',
        'The selected root does not exist in the historical tree',
      );
    resources[rootId] = {
      ...root,
      'aliases': mappings.entries
          .where((entry) => entry.value == rootId)
          .map((entry) => entry.key)
          .toList(),
    };
    final unavailable = <String>{};
    late AnalysisSnapshot snapshot;
    AnalysisSnapshot captureSnapshot() => AnalysisSnapshot(
      root: rootId,
      resources: resources.values.toList(),
      configuration: [if (configuration != null) configuration],
      engineIdentity: engine.assetIdentity,
      boundaries: [boundary],
    );
    for (var depth = 0; ; depth++) {
      cancellation?.throwIfCancelled();
      snapshot = captureSnapshot();
      final unorderedAliases = configuredAliasResources(
        snapshot.resources,
        mappings,
      );
      final acquired = await engine.request('acquireSources', {
        ...snapshot.toJson(),
        if (unorderedAliases.isNotEmpty) 'unorderedAliases': unorderedAliases,
      });
      final aliasOrders = admitSourceAcquisition(
        acquired,
        root: rootId,
        snapshot: snapshot.identity,
        resources: resources,
        unorderedAliases: unorderedAliases,
      );
      for (final order in aliasOrders.entries) {
        resources[order.key] = {
          ...resources[order.key]!,
          'aliases': order.value,
        };
      }
      final missing = <String>{
        for (final ref in acquired['references'] as List)
          if (ref['targetResource'] is String &&
              !resources.containsKey(
                mappings[ref['targetResource']] ?? ref['targetResource'],
              ) &&
              !unavailable.contains(ref['targetResource']))
            ref['targetResource'] as String,
      };
      if (missing.isEmpty) {
        snapshot = captureSnapshot();
        break;
      }
      if (depth >= 128 || resources.length + missing.length > 2048)
        throw GitFailure(
          'limit.git.resources',
          'Historical contract graph exceeds its resource/depth budget',
        );
      for (final target in missing) {
        final id = mappings[target] ?? target;
        final uri = Uri.tryParse(id);
        if (uri == null || uri.scheme != 'file') {
          unavailable.add(target);
          continue;
        }
        final path = uri.toFilePath();
        if (!p.isWithin(boundary, path)) {
          unavailable.add(target);
          continue;
        }
        final source = await read(
          p.posix.joinAll(p.split(p.relative(path, from: info.root))),
        );
        if (source == null) {
          unavailable.add(target);
          continue;
        }
        final aliases = mappings.entries
            .where((e) => e.value == id)
            .map((e) => e.key)
            .toList();
        resources[id] = {...source, if (aliases.isNotEmpty) 'aliases': aliases};
      }
    }
    // Discovery does not construct feedback for every partial dependency set.
    final analysis = await engine.request('analyse', snapshot.toJson());
    if (analysis['snapshot'] != snapshot.identity) {
      throw GitFailure(
        'git.protocol',
        'Historical analysis returned an unrelated snapshot',
      );
    }
    return GitHistoricalSnapshot(
      commit: commit,
      snapshot: snapshot,
      analysis: Map.unmodifiable(analysis),
      projectBoundary: boundary,
      rootPath: rootRelative,
    );
  }

  void _requireTrust() {
    if (!_trusted)
      throw GitFailure(
        'git.trust',
        'Trust this repository before an operation that can use hooks, helpers or remotes',
      );
  }

  String _path(String relative) {
    if (relative.isEmpty ||
        p.isAbsolute(relative) ||
        relative.contains('\u0000'))
      throw GitFailure('git.path', 'Choose a repository-relative path');
    final value = p.normalize(p.join(info.root, relative));
    if (value != info.root && !p.isWithin(info.root, value))
      throw GitFailure('git.path', 'Path leaves the repository');
    return value;
  }

  Future<_GitResult> _command(
    List<String> arguments, {
    bool readOnly = false,
    bool allowFailure = false,
    RunCancellation? cancellation,
    String? indexFile,
    String? objectDirectory,
    Uint8List? input,
  }) => _runStatic(
    executable,
    info.root,
    arguments,
    readOnly: readOnly,
    allowFailure: allowFailure,
    cancellation: cancellation,
    indexFile: indexFile,
    objectDirectory: objectDirectory,
    input: input,
  );
  static Future<_GitResult> _runStatic(
    String executable,
    String directory,
    List<String> arguments, {
    bool readOnly = false,
    bool allowFailure = false,
    RunCancellation? cancellation,
    String? indexFile,
    String? objectDirectory,
    Uint8List? input,
  }) async {
    final runtime = BusyApiGitRuntime(executable: executable);
    final runner = shared.ProcessGitRunner(
      executable: runtime.executable,
      helperPath: runtime.helper,
    );
    final result = await _gitCall(
      cancellation,
      (token) => runner.run(
        [
          if (readOnly) ...[
            '--no-optional-locks',
            '-c',
            'core.fsmonitor=false',
            '-c',
            'core.untrackedCache=false',
          ],
          ...arguments,
        ],
        cwd: directory,
        input: input,
        cancellation: token,
        deadline: const Duration(minutes: 2),
        environment: {
          // Historical objects describe the selected commit, without local
          // replacements or on-demand fetches from a promisor remote.
          if (readOnly) ...{
            'GIT_NO_REPLACE_OBJECTS': '1',
            'GIT_NO_LAZY_FETCH': '1',
          },
          if (indexFile != null) 'GIT_INDEX_FILE': indexFile,
          if (objectDirectory != null) 'GIT_OBJECT_DIRECTORY': objectDirectory,
        },
      ),
    );
    if (!result.success && !allowFailure) {
      throw GitFailure(
        'git.command',
        'Git ${arguments.first} failed: ${result.diagnostic}',
        command: arguments.first,
        exitCode: result.exitCode,
      );
    }
    return _GitResult(result.exitCode, result.stdout, result.stderr);
  }
}

Future<T> _gitCall<T>(
  RunCancellation? cancellation,
  Future<T> Function(shared.GitCancellation) operation,
) async {
  final token = shared.GitCancellation();
  final stopListening = cancellation?.listen(token.cancel);
  try {
    token.check();
    return await operation(token);
  } on shared.GitException catch (error) {
    final code = switch (error.code) {
      shared.GitErrorCode.cancelled => 'cancelled',
      shared.GitErrorCode.deadline => 'git.timeout',
      shared.GitErrorCode.outputLimit => 'git.output.limit',
      shared.GitErrorCode.trustRequired => 'git.trust',
      _ => 'git.command',
    };
    throw GitFailure(
      code,
      error.diagnostic.isEmpty
          ? 'Git operation failed: ${error.code.name}'
          : error.diagnostic,
      command: error.command.isEmpty ? null : error.command,
      exitCode: error.exitCode,
    );
  } finally {
    stopListening?.call();
  }
}

/// Imports use BusyAPI's private stage and ignore user/system Git
/// configuration. The engine still owns validation, cloning and cancellation.
class _PrivateCloneRunner implements shared.GitRunner {
  const _PrivateCloneRunner(this.process);
  final shared.ProcessGitRunner process;

  @override
  Future<shared.GitRunResult> run(
    List<String> arguments, {
    required String cwd,
    List<int>? input,
    shared.GitCancellation? cancellation,
    Duration? deadline,
    void Function(List<int>)? onStdout,
    void Function(String)? onProgress,
    String Function(String)? redactDiagnostic,
    Map<String, String> environment = const {},
    Map<int, List<int>> byteArguments = const {},
    int? maximumBytes,
  }) => process.run(
    arguments,
    cwd: cwd,
    input: input,
    cancellation: cancellation,
    deadline: deadline,
    onStdout: onStdout,
    onProgress: onProgress,
    redactDiagnostic: redactDiagnostic,
    environment: {
      ...environment,
      'GIT_CONFIG_NOSYSTEM': '1',
      'GIT_CONFIG_GLOBAL': '/dev/null',
      'GIT_CONFIG_COUNT': '2',
      'GIT_CONFIG_KEY_0': 'core.hooksPath',
      'GIT_CONFIG_VALUE_0': '/dev/null',
      'GIT_CONFIG_KEY_1': 'protocol.ext.allow',
      'GIT_CONFIG_VALUE_1': 'never',
    },
    byteArguments: byteArguments,
    maximumBytes: maximumBytes,
  );
}

class GitHistoricalSnapshot {
  const GitHistoricalSnapshot({
    required this.commit,
    required this.snapshot,
    required this.analysis,
    required this.projectBoundary,
    required this.rootPath,
  });
  final String commit, projectBoundary, rootPath;
  final AnalysisSnapshot snapshot;
  final Map<String, dynamic> analysis;
}
