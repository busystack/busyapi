import type {createGraph,Resource} from './engine';
import type {ReferenceGraph,GraphScope} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import type {SourceLocation,SourcePlan} from './source_plan';
import {ignoresRequestBody} from './operation_semantics';
import {modernFamily} from './specification';
import {standardOperationMethods} from './contexts';
import {migrationOperationUses} from './migration_operation_contexts';
import {ParameterSemantics} from './parameter_semantics';

/** Swagger 2.0 Path Item fixed fields cannot retain TRACE or additional
 * methods. Refuse at the operation before offering body-only decisions. */
export function checkOperationTarget(graph:ReferenceGraph,target:string,issue:MigrationIssue):void {
    if(target==='3.2')return;
    for(const operation of migrationOperationUses(graph)) {
        const parent=operation.source.pointer.slice(0,operation.source.pointer.lastIndexOf('/'));
        const additional=graph.scopeAs(operation.source.resource,parent,'operation-map')!==undefined;
        const wire=additional?operation.method:operation.method?.toUpperCase();
        if(wire&&!standardOperationMethods(target).some(method=>method.toUpperCase()===wire))
            issue(operation.source,'migration.operation.method','The selected target has no operation slot for the exact HTTP method '+wire,'target-representation');
    }
}

/** Check effective bodies before structural mappings can hide their original
 * meaning. OAS 3.0's ignored declaration cannot represent an active body. */
export function checkRequestBodyTarget(context:ReturnType<typeof createGraph>,_resources:Resource[],target:string,issue:MigrationIssue):void {
    if(target!=='3.0')return;
    const parameters=new ParameterSemantics(context.graph);
    for(const operation of migrationOperationUses(context.graph)){
        const scope=operation.source;
        const body=modernFamily(scope.family)?context.docs.get(scope.resource)!.dataNode(scope.pointer)?.children.has('requestBody')?
            {source:{resource:scope.resource,pointer:scope.pointer+'/requestBody'}}:undefined:
            scope.family==='2.0'?parameters.operation(scope.resource,scope.pointer,operation.pathItem).visible
                .find(parameter=>['body','formData'].includes(parameter.location??'')):undefined;
        if(!body)continue;
        if(operation.method===undefined)issue(body.source,'migration.body.method-context','This referenced operation has no captured HTTP method with which to prove request-body applicability in OpenAPI 3.0','unavailable-proof');
        else if(ignoresRequestBody('3.0',operation.method.toUpperCase()))
            issue(body.source,'migration.body.target-ignored','OpenAPI 3.0 consumers must ignore this method\'s request body; the target cannot retain its active request semantics','target-representation');
    }
}

export type MigrationOperationBodyOutput=Readonly<{
    omitted:'requestBody';history:SourceLocation;
    proof:Readonly<{kind:'oas3.0-ignored-request-body';context:ReferenceGraph;operation:GraphScope;applicability:readonly boolean[]}>;
}>;

/** Select an omission against the original operation and its actual captured
 * method uses. No generated declaration participates in applicability. */
export function migrationOperationBodyOutput(context:ReferenceGraph,scope:GraphScope,target:string,
    applicability:readonly boolean[],issue:MigrationIssue):MigrationOperationBodyOutput|undefined {
    if(scope.kind!=='operation'||scope.family!=='3.0'||target==='3.0'||
        !context.docs.get(scope.resource)!.dataNode(scope.pointer)?.children.has('requestBody'))return;
    const location={resource:scope.resource,pointer:scope.pointer+'/requestBody'};
    if(!applicability.length){
        issue(location,'migration.body.method-context','This referenced operation has no captured HTTP method with which to prove whether the source request body is applicable','unavailable-proof');return;
    }
    if(!applicability.includes(false))return;
    // A mixed binding includes an active use, so dropping its body is not an
    // equivalence. The actual compiler must represent the native uses first.
    if(applicability.includes(true)){
        issue(location,'migration.body.method-context','The captured operation still has conflicting method bindings after native ownership specialization; request-body equivalence is unproved','unavailable-proof');return;
    }
    if(!issue(location,'migration.body.ignored-activation','The target would activate a request body ignored by OpenAPI 3.0 consumers. Explicitly omit that declaration from the migrated copy to preserve effective request semantics','decision',['omit-ignored-body']))return;
    return Object.freeze({omitted:'requestBody',history:Object.freeze(location),proof:Object.freeze({
        kind:'oas3.0-ignored-request-body',context,operation:scope,applicability:Object.freeze([...applicability]),
    })});
}

/** A source 3.0 ignored body must not become active in another family.
 * A composed Swagger upgrade retains its originally active body instead. */
export function migrateOperationBodies(graph:ReferenceGraph,sources:Map<string,SourcePlan>,from:string,to:string,
    original:(scope:GraphScope)=>Readonly<{family:string;applicability:readonly boolean[]}>,issue:MigrationIssue):SourceLocation[] {
    const omitted:SourceLocation[]=[];
    if(from!=='3.0'||to==='3.0')return omitted;
    for(const scope of graph.entryScopes()) {
        if(scope.kind!=='operation'||scope.family!==from||!graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.children.has('requestBody'))continue;
        const captured=original(scope);if(captured.family!=='3.0')continue;
        const selected=migrationOperationBodyOutput(graph,scope,to,captured.applicability,issue);if(!selected)continue;
        const source=sources.get(scope.resource)!,pointer=source.current(selected.history.pointer);
        if(pointer!==undefined){source.remove(pointer);omitted.push(selected.history);}
    }
    return omitted;
}
