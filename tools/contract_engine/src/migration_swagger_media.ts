import {escape} from './document';
import type {ReferenceGraph,GraphScope,GraphTarget} from './reference_graph';
import type {SourceLocation} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import {swaggerMedia} from './swagger_operation';
import type {ParameterOccurrence} from './parameter_semantics';
import type {MigrationOperationUse} from './migration_operation_contexts';

export type MigrationSwaggerMediaUse=Readonly<{
    context:ReferenceGraph;use:MigrationOperationUse;body?:Readonly<ParameterOccurrence>;
    consumes:readonly string[];produces:readonly string[];
}>;
type BodyUse=Readonly<{context:ReferenceGraph;operation:MigrationOperationUse;parameter:Readonly<ParameterOccurrence>;media:readonly string[]}>;
type ResponseUse=Readonly<{context:ReferenceGraph;occurrence:Readonly<GraphTarget>;media:readonly string[]}>;
export type MigrationSwaggerBodyEnvelope=Readonly<{
    context:ReferenceGraph;scope:GraphScope;schema?:GraphScope;media:readonly string[];uses:readonly BodyUse[];
}>;
export type MigrationSwaggerResponseEnvelope=Readonly<{
    context:ReferenceGraph;scope:GraphScope;schema?:GraphScope;media:readonly string[];
    examples:readonly Readonly<{source:SourceLocation;mediaType:string}>[];uses:readonly ResponseUse[];
}>;
export type MigrationSwaggerMedia=Readonly<{
    bodies:readonly MigrationSwaggerBodyEnvelope[];responses:readonly MigrationSwaggerResponseEnvelope[];
}>;
const key=(location:SourceLocation)=>JSON.stringify([location.resource,location.pointer]);
const mediaKey=(media:readonly string[])=>JSON.stringify([...new Set(media)].sort());

/** Swagger media overrides belong to captured operation uses. The final
 * compiler places shared schemas and media-specialized body/response envelopes
 * directly; none of these facts describes a moved or generated source slot. */
export function planSwaggerMedia(contexts:readonly ReferenceGraph[],operations:readonly MigrationSwaggerMediaUse[],issue:MigrationIssue):MigrationSwaggerMedia {
    const scopes=contexts.flatMap(graph=>[...graph.entryScopes()].filter(scope=>scope.family==='2.0').map(scope=>({graph,scope})));
    const bodyUses=new Map<string,BodyUse[]>(),responseUses=new Map<string,ResponseUse[]>();
    const useKey=(context:ReferenceGraph,location:SourceLocation)=>JSON.stringify([context.root,location.resource,location.pointer]);
    const responseEdges=new Map(contexts.map(context=>[context,new Map(context.entryReferences()
        .filter(edge=>edge.keyword==='$ref'&&edge.kind==='response').map(edge=>[key(edge),edge]))]));
    for(const operation of operations){
        if(operation.body?.definition){
            const identity=useKey(operation.context,operation.body.definition),uses=bodyUses.get(identity)??[];
            uses.push(Object.freeze({context:operation.context,operation:operation.use,parameter:operation.body,media:operation.consumes}));
            bodyUses.set(identity,uses);
        }
        const context=operation.context,source=operation.use.source;
        const edges=responseEdges.get(context)!;
        const declarations=context.docs.get(source.resource)!.dataNode(source.pointer+'/responses');
        for(const name of declarations?.children.keys()??[]){
            if(name.startsWith('x-'))continue;
            const occurrence={resource:source.resource,pointer:source.pointer+'/responses/'+escape(name),kind:'response'};
            let current:SourceLocation=occurrence;const seen=new Set<string>();
            for(let depth=0;depth<=128;depth++){
                const identity=key(current),value=context.docs.get(current.resource)?.dataNode(current.pointer)?.value;
                if(seen.has(identity)||depth===128){issue(occurrence,'migration.response.reference','A response reference chain has no bounded concrete owner','source-incomplete');break;}
                seen.add(identity);
                if(typeof value?.$ref!=='string'){
                    const owner=useKey(context,current),uses=responseUses.get(owner)??[];
                    if(!uses.some(use=>use.context===context&&key(use.occurrence)===key(occurrence)&&mediaKey(use.media)===mediaKey(operation.produces)))
                        uses.push(Object.freeze({context,occurrence:Object.freeze(occurrence),media:operation.produces}));
                    responseUses.set(owner,uses);break;
                }
                const edge=edges.get(identity);
                if(edge?.resolution!=='resolved'){
                    issue(occurrence,'migration.response.reference','A response reference has no captured concrete owner','source-incomplete');break;
                }
                current={resource:edge.targetResource!,pointer:edge.targetPointer!};
            }
        }
    }
    const bodies:MigrationSwaggerBodyEnvelope[]=[],responses:MigrationSwaggerResponseEnvelope[]=[];
    for(const {graph:context,scope}of scopes){
        const doc=context.docs.get(scope.resource)!,node=doc.dataNode(scope.pointer)!;
        if(typeof node.value?.$ref==='string')continue;
        if(scope.kind==='parameter'&&node.value?.in==='body'){
            const uses=bodyUses.get(useKey(context,scope))??[];
            bodies.push(Object.freeze({context,scope,schema:context.scopeAs(scope.resource,scope.pointer+'/schema','schema'),
                media:uses[0]?.media??Object.freeze([...swaggerMedia(context,context.root,'','consumes')]),uses:Object.freeze(uses)}));
        }
        if(scope.kind!=='response')continue;
        const uses=responseUses.get(useKey(context,scope))??[],schema=context.scopeAs(scope.resource,scope.pointer+'/schema','schema');
        const examples=[...doc.dataNode(scope.pointer+'/examples')?.children.keys()??[]].map(mediaType=>Object.freeze({
            source:Object.freeze({resource:scope.resource,pointer:scope.pointer+'/examples/'+escape(mediaType)}),mediaType,
        }));
        // Swagger declares no response content without a schema. Creating a
        // 3.x media envelope solely for these examples would activate a body.
        if(!schema&&examples.length)issue({...scope,pointer:scope.pointer+'/examples'},'migration.response.examples-without-schema',
            'Swagger declares no response content without schema; OpenAPI media examples require content and would change that meaning','target-representation');
        responses.push(Object.freeze({context,scope,schema,media:schema?(uses[0]?.media??Object.freeze([...swaggerMedia(context,context.root,'','produces')])):Object.freeze([]),
            examples:Object.freeze(examples),uses:Object.freeze(uses)}));
    }
    return Object.freeze({bodies:Object.freeze(bodies),responses:Object.freeze(responses)});
}
