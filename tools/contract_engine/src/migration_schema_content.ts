import { MigrationSchemaProofs } from './migration_schema_proofs';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { SourceLocation } from './source_plan';

export type MigrationContentOutput=Readonly<{
    omitted:ReadonlySet<string>;conjunctions:readonly never[];preserved:readonly never[];
    history:readonly SourceLocation[];
    unapplied:readonly Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'inactive-content';domains:ReadonlySet<string>;mediaTypeAbsent:boolean}>}>[];
}>;

/** Validation 2020-12 §8: content fields annotate strings, never assert that
 * arbitrary strings decode or conform. The original domain/media declaration
 * qualifies retirement of this application, not an independently entered
 * child Schema. Active content semantics remain with the binary/media owner. */
export function compileMigrationContentOutput(context:ReferenceGraph,scope:GraphScope,target:string):MigrationContentOutput|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(!value||typeof value!=='object'||Array.isArray(value))return;
    const domains=new MigrationSchemaProofs(context).domains(scope),noStrings=!domains.has('string');
    const omitted=new Set<string>(),history:SourceLocation[]=[],unapplied:MigrationContentOutput['unapplied'][number][]=[];
    if(Object.hasOwn(value,'contentSchema')&&(noStrings||!Object.hasOwn(value,'contentMediaType'))){
        omitted.add('contentSchema');
        const child=context.scopeAs(scope.resource,scope.pointer+'/contentSchema','schema');
        if(child)unapplied.push(Object.freeze({context,application:scope,scope:child,
            proof:Object.freeze({kind:'inactive-content',domains,mediaTypeAbsent:!Object.hasOwn(value,'contentMediaType')})}));
    }
    if(noStrings)for(const name of ['contentEncoding','contentMediaType'])if(Object.hasOwn(value,name)){
        omitted.add(name);history.push(Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+name}));
    }
    return omitted.size?Object.freeze({omitted,conjunctions:Object.freeze([] as const),preserved:Object.freeze([] as const),
        history:Object.freeze(history),unapplied:Object.freeze(unapplied)}):undefined;
}
