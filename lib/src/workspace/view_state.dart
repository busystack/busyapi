import 'package:busyapi_core/busyapi_core.dart';

typedef RootView = ({
  SourceLocation location,
  String? active,
  String mode,
  bool preview,
});
typedef NavigationView = ({
  SourceLocation location,
  String active,
  String mode,
});
typedef ReferenceObjectKey = ({SourceLocation location, bool data});
typedef ReferenceTextKey = ({SourceLocation location, String format});
typedef ReferenceViewState = ({
  String query,
  double scroll,
  ReferenceTarget? detail,
  List<ReferenceTarget> trail,
});
typedef SchemaTreeView = ({
  Set<String> expanded,
  Map<String, int> counts,
  String? selection,
  double scroll,
});
typedef FilePresenceView = ({
  SourceLocation location,
  int tab,
  bool active,
  bool selected,
  int navigation,
  String? fallback,
});

/// Reference presentation choices accompany a source location; they do not
/// participate in source ownership or retain an old transport response.
class ReferenceTarget {
  const ReferenceTarget(
    this.location, {
    this.data = false,
    this.kind,
    this.parentKind,
    this.direction,
    this.operation = false,
    this.range,
    this.generation,
    this.snapshot,
    this.identity,
    this.outdated = false,
  });
  factory ReferenceTarget.fromJson(Map value, {String? root}) =>
      ReferenceTarget(
        SourceLocation.fromJson(value, root: root),
        data: value['data'] == true,
        kind: value['kind'] as String?,
        parentKind: value['parentKind'] as String?,
        direction: value['direction'] as String?,
        range: switch (value['range']) {
          [int start, int end] => SourceRange(start, end),
          _ => null,
        },
        generation: value['generation'] as int?,
        snapshot: value['snapshot'] as String?,
        identity: value['identity'] as String?,
        outdated: value['outdated'] == true,
        operation:
            value['method'] is String ||
            value['kind'] == 'operation' ||
            value['operation'] == true,
      );
  final SourceLocation location;
  final bool data, operation, outdated;
  final String? kind, parentKind, direction, snapshot, identity;
  final SourceRange? range;
  final int? generation;
  ReferenceTarget follow(SemanticTransition transition) => ReferenceTarget(
    location.follow(transition),
    data: data,
    kind: kind,
    parentKind: parentKind,
    direction: direction,
    operation: operation,
    // A physical edit invalidates old CST offsets even outside its subtree.
    range: location.resource == transition.resource ? null : range,
    generation: location.resource == transition.resource ? null : generation,
    snapshot: snapshot,
    identity: identity,
    outdated: outdated,
  );
  Map<String, Object?> toJson() => {
    ...location.toJson(),
    'data': data,
    'kind': kind,
    'parentKind': parentKind,
    'direction': direction,
    'operation': operation,
    if (range case final at?) 'range': [at.start, at.end],
    if (generation != null) 'generation': generation,
    if (snapshot != null) 'snapshot': snapshot,
    if (identity != null) 'identity': identity,
    if (outdated) 'outdated': true,
  };
}
