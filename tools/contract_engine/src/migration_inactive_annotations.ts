import type { GraphScope, ReferenceGraph } from './reference_graph';

export type MigrationInactiveAnnotationsOutput=Readonly<{
    omitted:ReadonlySet<string>;conjunctions:readonly never[];
}>;

/** False native annotations impose no target assertion. Any separately typed
 * Schema at the same captured scalar remains an independent original entry. */
export function compileMigrationInactiveAnnotationsOutput(context:ReferenceGraph,scope:GraphScope,target:string):MigrationInactiveAnnotationsOutput|undefined {
    if(target!=='2.0'||scope.family==='2.0')return;
    const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(context.referenceObject(value,scope))return;
    const omitted=new Set<string>();
    for(const name of ['writeOnly','deprecated'])if(value?.[name]===false)omitted.add(name);
    return omitted.size?Object.freeze({omitted,conjunctions:Object.freeze([] as const)}):undefined;
}
