import 'package:busyapi_core/busyapi_core.dart' show SourceLocation;

import 'package:flutter/widgets.dart';

import '../workspace/workspace_controller.dart';
import 'reference_markdown.dart';

/// Reading state belongs to root/resource/occurrence, never the projected text
/// or whichever object happens to be selected when an old callback completes.
class OwnedReferenceMarkdownText extends StatelessWidget {
  const OwnedReferenceMarkdownText({
    super.key,
    required this.controller,
    required this.root,
    required this.resource,
    required this.pointer,
    required this.text,
    this.base,
    this.parseMarkup = true,
  });
  final WorkspaceController controller;
  final String root, resource, pointer, text;
  final Uri? base;
  final bool parseMarkup;
  @override
  Widget build(BuildContext context) {
    final owner = controller.project,
        revision = controller.semanticViewRevision;
    final stateKey = (
      location: SourceLocation(root, resource, pointer),
      format: 'commonmark',
    );
    final previous = controller.referenceText[stateKey];
    return ReferenceMarkdownText(
      key: ValueKey((owner, stateKey)),
      text: text,
      base: base,
      parseMarkup: parseMarkup,
      initialReadingState: previous ?? const {},
      onReadingStateChanged: (state) {
        if (controller.disposed ||
            !identical(controller.project, owner) ||
            controller.root != root ||
            controller.semanticViewRevision != revision) {
          return;
        }
        final states = controller.referenceText..remove(stateKey);
        states[stateKey] = state;
        while (states.length > 64) {
          states.remove(states.keys.first);
        }
      },
    );
  }
}
