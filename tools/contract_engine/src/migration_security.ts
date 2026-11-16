import {escape,SourceError} from './document';
import {type ReferenceGraph,type GraphScope,type GraphReference} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import {modernFamily,type SpecificationFamily} from './specification';
import {securityRequirementChain,securityRequirementDefinition,securityRequirementValuesAllowed} from './security_requirements';
import type {SourceLocation} from './source_plan';
import {referenceValue} from './reference_choices';
import {capturedMigrationOccurrence,type MigrationOutputName,type MigrationOutputOccurrence} from './migration_occurrences';

type SecurityDefinition=Readonly<{scope:GraphScope;annotation?:GraphScope;descriptions:readonly GraphScope[];chain:readonly GraphScope[];
    edges:readonly Readonly<{reference:GraphReference;target:GraphScope;annotation?:GraphScope}>[]}>;
type SecurityAlias=Readonly<{scope:GraphScope;definition:SecurityDefinition;ignored:boolean}>;
type SecurityBinding=Readonly<{reference:GraphReference;captured:GraphScope;scope:GraphScope;definition:SecurityDefinition}>;
type SecuritySelection=Readonly<{graph:ReferenceGraph;aliases:readonly SecurityAlias[];bindings:readonly SecurityBinding[]}>;

/** Canonical definitions and annotation precedence belong to the captured
 * native chain. Final occurrences use this original interpretation. */
function securityBindingSelections(graphs:readonly ReferenceGraph[],families:readonly string[],target:SpecificationFamily):readonly SecuritySelection[] {
    if(target==='3.2')return [];
    const selections:SecuritySelection[]=[];let bindingCount=0;
    for(const graph of [...graphs].sort((a,b)=>a.root.localeCompare(b.root))){
        const definitions=new Map<GraphScope,SecurityDefinition>();
        const definition=(entered:GraphScope):SecurityDefinition=>{
            const known=definitions.get(entered);if(known)return known;
            const chain=securityRequirementChain(graph,entered);
            if(!chain)throw new SourceError('migration.security.target','A Security Scheme alias has no finite captured definition');
            const scopes=chain.map(at=>graph.scopeAs(at.resource,at.pointer,'security')!),descriptions:GraphScope[]=[],
                edges:{reference:GraphReference;target:GraphScope;annotation?:GraphScope}[]=[];
            let annotation:GraphScope|undefined;
            for(let index=scopes.length-1;index>=0;index--){
                const owner=scopes[index];
                if(index<scopes.length-1){
                    const reference=graph.referenceAs(owner.resource,owner.pointer,'$ref','security');
                    if(!reference)throw new SourceError('migration.security.target','A Security Scheme alias chain has no captured reference');
                    edges.push(Object.freeze({reference,target:scopes[index+1],annotation}));
                }
                const value=graph.docs.get(owner.resource)!.dataNode(owner.pointer)!.value;
                if(typeof value.description==='string'&&(!graph.referenceObject(value,owner)||modernFamily(owner.family))){
                    annotation=owner;descriptions.push(owner);
                }
            }
            const result=Object.freeze({scope:scopes.at(-1)!,annotation,descriptions:Object.freeze(descriptions.reverse()),
                chain:Object.freeze(scopes),edges:Object.freeze(edges.reverse())});
            definitions.set(entered,result);return result;
        };
        const aliases:SecurityAlias[]=[],bindings:SecurityBinding[]=[];
        if(target==='2.0'||target==='3.0')for(const scope of graph.entryScopes()){
            const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            if(scope.kind!=='security'||!families.includes(scope.family)||!graph.referenceObject(value,scope)||
                target==='3.0'&&(!modernFamily(scope.family)||!Object.hasOwn(value,'description')))continue;
            const ignored=Object.keys(value).some(field=>field!=='$ref'&&(!modernFamily(scope.family)||field!=='description'&&field!=='summary'));
            aliases.push(Object.freeze({scope,definition:definition(scope),ignored}));
        }
        const references=graph.entryReferences().filter(reference=>reference.connection==='security'&&reference.targetUri!==undefined&&families.includes(reference.family))
            .sort((a,b)=>JSON.stringify([a.resource,a.pointer,a.keyword]).localeCompare(JSON.stringify([b.resource,b.pointer,b.keyword])));
        for(const reference of references){
            if(++bindingCount>4096)throw new SourceError('limit.migration.security','Security binding conversion exceeds 4096 captured bindings');
            if(reference.resolution!=='resolved')throw new SourceError('migration.security.target','A URI binding requires a resolved captured Security Scheme');
            const captured=graph.scopeAs(reference.targetResource!,reference.targetPointer!,'security');
            if(!captured)throw new SourceError('migration.security.target','A URI binding has no typed Security Scheme owner');
            const selected=definition(captured);
            bindings.push(Object.freeze({reference,captured,scope:target==='2.0'?selected.scope:captured,definition:selected}));
        }
        selections.push(Object.freeze({graph,aliases:Object.freeze(aliases),bindings:Object.freeze(bindings)}));
    }
    return Object.freeze(selections);
}

type CapturedSecurityOccurrence=Extract<MigrationOutputOccurrence,{kind:'captured'}>;
export type MigrationSecurityBindingsOutput=Readonly<{
    aliases:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;definitionScope:GraphScope;occurrence:CapturedSecurityOccurrence;
        replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
            proof:Readonly<{kind:'security-definition';chain:readonly GraphScope[];annotation?:GraphScope}>}>;
        inlinedReferences:readonly Readonly<{context:ReferenceGraph;reference:GraphReference;target:GraphScope;complete:boolean}>[]}>[];
    definitions:readonly Readonly<{context:ReferenceGraph;name:string;sourceScope:GraphScope;occurrence:CapturedSecurityOccurrence}>[];
    requirements:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;occurrence:CapturedSecurityOccurrence}>[];
    history:readonly Readonly<{context:ReferenceGraph;source:SourceLocation}>[];
    documentation:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;description:CapturedSecurityOccurrence}>[];
}>;

/** URI requirements become distinct final entry-local names. Inline children
 * are copied only for those actual placements; references keep their intended
 * targets and no new text, native interpretation or provenance map is made. */
export function compileMigrationSecurityBindings(graphs:readonly ReferenceGraph[],families:readonly string[],target:SpecificationFamily,
    callbacks:Readonly<{
        reserveName:(context:ReferenceGraph,scope:GraphScope,label:string,identity:string,reserved:ReadonlySet<string>)=>string;
        native:(context:ReferenceGraph,scope:GraphScope)=>CapturedSecurityOccurrence;
        reservedNames?:ReadonlySet<string>;
    }>):MigrationSecurityBindingsOutput {
    const aliases:MigrationSecurityBindingsOutput['aliases'][number][]=[],definitions:MigrationSecurityBindingsOutput['definitions'][number][]=[],
        requirements:MigrationSecurityBindingsOutput['requirements'][number][]=[],history:MigrationSecurityBindingsOutput['history'][number][]=[],
        documentation:MigrationSecurityBindingsOutput['documentation'][number][]=[];
    let work=0;
    const copy=(occurrence:MigrationOutputOccurrence,depth=0):MigrationOutputOccurrence=>{
        if(++work>200000||depth>128)throw new SourceError('limit.migration.security','Security material copying exceeds 200000 typed states or 128 levels');
        const member=(item:MigrationOutputOccurrence)=>copy(item,depth+1);
        if(occurrence.kind==='mapping')return {...occurrence,fields:new Map([...occurrence.fields].map(([name,item])=>[name,member(item)]))};
        if(occurrence.kind==='array')return {...occurrence,members:occurrence.members.map(member)};
        if(occurrence.kind==='captured')return {...occurrence,
            ...(occurrence.fields?{fields:new Map([...occurrence.fields].map(([name,item])=>[name,member(item)]))}:{}),
            ...(occurrence.members?{members:occurrence.members.map(member)}:{}),
            ...(occurrence.names?{names:new Map([...occurrence.names].map(([name,item])=>[name,typeof item==='string'?item:member(item) as Exclude<MigrationOutputName,string>]))}:{})};
        return {...occurrence};
    };
    if(target==='3.0'||target==='3.1'){
        const reserved=new Set(callbacks.reservedNames);
        for(const graph of graphs){
            for(const reference of graph.entryReferences())if(reference.connection==='security')reserved.add(reference.value);
            for(const name of graph.docs.get(graph.root)?.dataNode('/components/securitySchemes')?.children.keys()??[])reserved.add(name);
        }
        for(const {graph,aliases:selectedAliases,bindings}of securityBindingSelections(graphs,families,target)){
            const materialized=new Map<GraphScope,CapturedSecurityOccurrence>(),descriptions=new Map<GraphScope,boolean>();
            for(const {scope,definition,ignored}of selectedAliases){
                const terminal=copy(callbacks.native(graph,definition.scope)) as CapturedSecurityOccurrence,
                    fields=new Map(terminal.fields),annotation=definition.annotation;
                if(annotation)fields.set('description',capturedMigrationOccurrence(graph.docs.get(annotation.resource)!,annotation.pointer+'/description',{context:graph,scope:annotation}));
                const occurrence=Object.freeze({...terminal,fields,
                    application:{identity:JSON.stringify(['security-reference-description',graph.root,scope.resource,scope.pointer]),omitted:['description']},
                    origins:Object.freeze([...terminal.origins??[],{document:graph.docs.get(scope.resource)!,pointer:scope.pointer,context:graph,scope,complete:true}]),
                });
                const inlinedReferences=Object.freeze(definition.edges.map(edge=>Object.freeze({context:graph,reference:edge.reference,target:edge.target,
                    complete:annotation===edge.annotation})));
                materialized.set(scope,occurrence);aliases.push(Object.freeze({context:graph,scope,definitionScope:definition.scope,occurrence,
                    replacement:Object.freeze({context:graph,application:scope,scope:definition.scope,
                        proof:Object.freeze({kind:'security-definition',chain:definition.chain,annotation})}),inlinedReferences}));
                if(ignored)history.push(Object.freeze({context:graph,source:Object.freeze({resource:scope.resource,pointer:scope.pointer})}));
                for(const owner of definition.descriptions)descriptions.set(owner,descriptions.get(owner)===true||owner===annotation);
            }
            const renamed=new Map<GraphScope,Map<string,string>>();
            for(const {reference,captured}of bindings){
                const identity=JSON.stringify([graph.root,reference.resource,reference.pointer,reference.keyword,reference.targetResource,reference.targetPointer]);
                const name=callbacks.reserveName(graph,captured,'security_binding',identity,reserved);reserved.add(name);
                const occurrence=copy(materialized.get(captured)??callbacks.native(graph,captured)) as CapturedSecurityOccurrence;
                definitions.push(Object.freeze({context:graph,name,sourceScope:captured,occurrence}));
                const scope=graph.scopeAs(reference.resource,reference.pointer,'security-requirement');
                if(!scope)throw new SourceError('migration.security.owner','A URI binding lost its independently owned requirement occurrence');
                const names=renamed.get(scope)??new Map<string,string>();names.set(reference.keyword,name);renamed.set(scope,names);
            }
            for(const [scope,names]of renamed)requirements.push(Object.freeze({context:graph,scope,
                occurrence:Object.freeze({...capturedMigrationOccurrence(graph.docs.get(scope.resource)!,scope.pointer,{context:graph,scope}),names}) as CapturedSecurityOccurrence}));
            for(const [scope,rendered]of descriptions)if(!rendered)documentation.push(Object.freeze({context:graph,scope,
                description:capturedMigrationOccurrence(graph.docs.get(scope.resource)!,scope.pointer+'/description',{context:graph,scope}) as CapturedSecurityOccurrence}));
        }
    }
    return Object.freeze({aliases:Object.freeze(aliases),definitions:Object.freeze(definitions),requirements:Object.freeze(requirements),
        history:Object.freeze(history),documentation:Object.freeze(documentation)});
}

/** URI publication must be injective over independently configured source
 * spellings, including different OR entries and different API roots. Reuse
 * the canonical spelling prover and redundant URI dot segments; never merge
 * settings just because two connections resolve to the same scheme. */
export function migrationSecurityUriSpellings(graphs:readonly ReferenceGraph[],configured:ReadonlySet<string>) {
    const reserved=new Set(configured),assigned=new Map<string,string>();
    for(const graph of graphs)for(const reference of graph.entryReferences())
        if(reference.connection==='security')reserved.add(reference.value);
    return (graph:ReferenceGraph,reference:GraphReference,occupied:ReadonlySet<string>,absolute=false):string|undefined=>{
        const target=graph.scopeAs(reference.targetResource!,reference.targetPointer!,'security');
        if(!target)return;
        const excluded=new Set([...reserved,...occupied]);excluded.delete(reference.value);
        for(const [name,origin]of assigned)if(origin!==reference.value)excluded.add(name);
        // Component names, even URI-looking ones, always win in this entry.
        for(const name of graph.docs.get(graph.root)!.dataNode('/components/securitySchemes')?.children.keys()??[])excluded.add(name);
        const scope=graph.referenceOwner(reference)??reference;
        const value=referenceValue(graph,{...scope,kind:'security'},target,'security',excluded,{absolute,connection:'security'});
        if(value!==undefined)assigned.set(value,reference.value);
        return value;
    };
}

/** Roles are standard in 3.1/3.2 but have no in-band representation in older
 * non-OAuth requirements (3.1.2 §4.8.30; 3.0.4 §4.7.30; 2.0 §6.4.26).
 * Check original graph connections before target validation can obscure them. */
export function checkSecurityRequirementTarget(graph:ReferenceGraph,target:SpecificationFamily,issue:MigrationIssue):void {
    if(target==='3.0')for(const scope of graph.entryScopes())if(scope.kind==='security'&&
        graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value?.type==='mutualTLS')
        issue(scope,'migration.security.mutual-tls','OpenAPI 3.0 has no mutual TLS Security Scheme representation','target-representation');
    if(target==='2.0'||target==='3.0')for(const scope of graph.entryScopes())if(scope.kind==='security'){
        const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(graph.referenceObject(value,scope)&&modernFamily(scope.family)&&Object.hasOwn(value,'summary'))
            issue({...scope,pointer:scope.pointer+'/summary'},'migration.security.reference-summary',
                'The selected older Security Scheme cannot retain this Reference Object summary override','target-representation');
    }
    for(const reference of graph.references){
        if(reference.connection!=='security'||reference.resolution!=='resolved'||reference.targetResource===undefined||reference.targetPointer===undefined)continue;
        const definition=securityRequirementDefinition(graph,{resource:reference.targetResource,pointer:reference.targetPointer,kind:'security'});
        const value=definition&&graph.docs.get(definition.resource)?.dataNode(definition.pointer)?.value;
        if(definition&&target==='2.0'&&value?.type==='openIdConnect'){
            issue(definition,'migration.security.type','Swagger has no OpenID Connect Security Scheme representation and cannot retain its scope requirements','target-representation');
            continue;
        }
        const pointer=reference.pointer+'/'+escape(reference.keyword),roles=graph.docs.get(reference.resource)?.dataNode(pointer);
        if(roles?.kind==='array'&&!securityRequirementValuesAllowed(target,value?.type,roles.children.size))
            issue({resource:reference.resource,pointer},'migration.security.roles','The target requires an empty non-OAuth security list and cannot retain these role requirements','target-representation');
    }
}
