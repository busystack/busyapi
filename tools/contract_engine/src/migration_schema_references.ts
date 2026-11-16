import { SourceError } from './document';
import { type GraphReference, type GraphScope, type ReferenceGraph } from './reference_graph';
import { projectSchemaReference, type SchemaReferenceProjection } from './schema_reference_projection';

export type MigrationSchemaReference=Readonly<{
    context:ReferenceGraph;scope:GraphScope;reference:GraphReference;keyword:'$ref'|'$dynamicRef';
    mode:'replacement'|'applicator';ignoredSiblings:readonly string[];
    projection:Readonly<SchemaReferenceProjection>;target?:GraphScope;candidates:readonly GraphScope[];
}>;
export type MigrationSchemaReferenceRequirements=Readonly<{
    references:readonly MigrationSchemaReference[];
    requiredAnchors:readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[];
}>;

/** Keep each original entry/role/resource interpretation. Fixed targets and
 * dynamic candidate closure come only from the canonical projection; output
 * layout cannot select a candidate or turn ignored siblings into assertions. */
export function migrationSchemaReferences(contexts:readonly ReferenceGraph[],selected?:ReadonlyMap<ReferenceGraph,ReadonlySet<GraphScope>>):MigrationSchemaReferenceRequirements {
    const references:MigrationSchemaReference[]=[],requiredAnchors:{context:ReferenceGraph;scope:GraphScope}[]=[];
    const anchors=new Set<GraphScope>();let work=0;
    for(const context of contexts)for(const reference of selected?context.references:context.entryReferences()){
        if(selected&&!selected.get(context)?.has(context.referenceOwner(reference)!))continue;
        if(reference.kind!=='schema'||reference.connection||!['$ref','$dynamicRef'].includes(reference.keyword))continue;
        const scope=context.scopeAs(reference.resource,reference.pointer,'schema')!;
        const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        const mode=context.referenceObject(value,scope)?'replacement':'applicator';
        const ignoredSiblings=Object.freeze(mode==='replacement'?Object.keys(value).filter(name=>name!==reference.keyword):[]);
        work+=1+(reference.dynamic?.candidates.length??0)+ignoredSiblings.length;
        if(work>2000000)throw new SourceError('limit.migration.dynamic','Reference binding inspection exceeds 2000000 captured states');
        const projection=Object.freeze(projectSchemaReference(reference));
        const target=projection.state==='fixed'?context.scopeAs(projection.target.resource,projection.target.pointer,'schema'):undefined;
        const candidates=Object.freeze(projection.state==='dynamic'?projection.candidates.map(candidate=>context.scopeAs(candidate.resource,candidate.pointer,'schema')!):[]);
        references.push(Object.freeze({context,scope,reference,keyword:reference.keyword as '$ref'|'$dynamicRef',mode,ignoredSiblings,
            projection,...(target?{target}:{}),candidates}));
        if(reference.dynamic&&projection.state!=='fixed')for(const candidate of reference.dynamic.candidates){
            const scope=context.scopeAs(candidate.resource,candidate.pointer,'schema')!;
            if(!anchors.has(scope)){anchors.add(scope);requiredAnchors.push(Object.freeze({context,scope}));}
        }
    }
    return Object.freeze({references:Object.freeze(references),requiredAnchors:Object.freeze(requiredAnchors)});
}
