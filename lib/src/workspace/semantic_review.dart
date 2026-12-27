import 'dart:io';

import 'package:busyapi_core/busyapi_core.dart';
import 'package:file_selector/file_selector.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path/path.dart' as p;

import '../app/busyapi_design.dart';
import '../app/busyapi_dialogs.dart';
import '../app/localization.dart';
import '../platform/external_uri_service.dart';
import 'workspace_controller.dart';
import '../app/busyapi_disclosure.dart';
import '../comparison/review_comparison.dart';

Future<void> showSemanticReview(
  BuildContext context,
  WorkspaceController controller,
  Future<void> Function(Map<String, dynamic>) reveal,
) async {
  final project = controller.project, root = controller.root;
  if (project == null || root == null) return;
  final revision = TextEditingController(text: 'HEAD~1');
  final link = TextEditingController();
  var mergeBase = false;
  ModalRoute<bool>? selectionRoute;
  final accepted = await showBusyApiModalDialog<bool>(
    onRoutePushed: (route, _) => selectionRoute = route,
    context: context,
    builder: (context) => StatefulBuilder(
      builder: (context, setState) => BusyApiDialogShell(
        title: context.l10n.semanticReview,
        actions: [
          BusyApiDialogButton(
            label: context.l10n.cancel,
            onPressed: () => Navigator.pop(context, false),
          ),
          BusyApiDialogButton(
            label: context.l10n.semanticReview,
            suggested: true,
            onPressed: () => Navigator.pop(context, true),
          ),
        ],
        children: [
          BusyApiGroupedList(
            children: [
              BusyApiGroupedTextEntry(
                controller: revision,
                label: context.l10n.semanticBaseline,
              ),
              BusyApiSwitchRow(
                value: mergeBase,
                title: context.l10n.semanticMergeBase,
                onChanged: (value) => setState(() => mergeBase = value),
              ),
              BusyApiGroupedTextEntry(
                controller: link,
                label: context.l10n.semanticReviewLink,
              ),
            ],
          ),
        ],
      ),
    ),
  );
  await selectionRoute?.completed;
  final revisionText = revision.text, linkText = link.text;
  revision.dispose();
  link.dispose();
  if (accepted != true || !context.mounted) return;
  final repository = await GitRepository.discover(project.access.boundary);
  if (!context.mounted) return;
  if (repository == null) {
    throw CoreFailure('git.repository', context.l10n.gitNoRepository);
  }
  final baselineRevision = mergeBase
      ? await repository.mergeBase('HEAD', revisionText)
      : revisionText;
  final historical = await repository.historicalSnapshot(
    revision: baselineRevision,
    projectBoundary: project.access.boundary,
    rootPath: p.relative(
      Uri.parse(root).toFilePath(),
      from: project.access.boundary,
    ),
    engine: project.engine,
  );
  final current = await project.captureContractSnapshot(root);
  final review = await OasdiffAdapter().compare(
    historical.snapshot,
    current.snapshot,
    project.engine,
    baselineAnalysis: historical.analysis,
    currentAnalysis: current.analysis,
  );
  if (!context.mounted || !identical(project, controller.project)) return;
  await showBusyApiModalDialog<void>(
    context: context,
    builder: (context) => BusyApiDialogShell(
      title: context.l10n.semanticReview,
      maxWidth: BusyApiSizes.modalMaxWidth,
      actions: [
        BusyApiDialogButton(
          label: context.l10n.close,
          onPressed: () => Navigator.pop(context),
        ),
      ],
      children: [
        Text(
          review.complete
              ? context.l10n.semanticQualified
              : context.l10n.semanticIncomplete,
        ),
        SelectableText(
          context.l10n.semanticInputDetails(
            historical.commit,
            current.snapshot.sourceIdentity,
            review.toolVersion,
          ),
        ),
        SizedBox(
          height:
              MediaQuery.sizeOf(context).height *
              BusyApiSizes.modalMaxHeightFraction /
              2,
          child: ListView(
            children: [
              for (final change in review.changes)
                BusyApiActionRow(
                  title:
                      '${context.l10n.semanticSeverity(change.severity.name)} · ${change.rule}',
                  subtitle:
                      '${change.method ?? ''} ${change.path ?? ''} · ${change.message}',
                  onTap: change.after == null && change.before == null
                      ? null
                      : () => reveal(
                          Map<String, dynamic>.from(
                            change.after ?? change.before!,
                          ),
                        ),
                ),
            ],
          ),
        ),
        BusyApiDisclosure(
          title: Text(context.l10n.semanticRawDiff),
          children: [BusyApiRawSourceView(source: review.rawDiff, patch: true)],
        ),
        BusyApiDisclosure(
          title: Text(context.l10n.semanticDerivedInputs),
          children: [
            BusyApiReviewComparison(
              before: review.baselineText,
              after: review.currentText,
            ),
          ],
        ),
        Wrap(
          spacing: BusyApiSpacing.sm,
          children: [
            BusyApiPushButton.standard(
              onPressed: () async {
                final target = await getSaveLocation(
                  suggestedName: 'busyapi-semantic-review.txt',
                );
                if (target != null) {
                  await File(target.path)
                      .writeAsString(review.summary(), flush: true);
                }
              },
              child: Text(context.l10n.semanticExport),
            ),
            if (linkText.isNotEmpty)
              BusyApiPushButton.standard(
                onPressed: () => ExternalUriService().open(Uri.parse(linkText)),
                child: Text(context.l10n.semanticOpenLink),
              ),
          ],
        ),
      ],
    ),
  );
}
