import {richTextField} from './authoring';
import {segments,SourceError} from './document';
import {relativeMarkdownDestinations} from './markdown_links';
import {relocateSharedMarkdownLinks} from './markdown_relocation';
import type {RelocationField} from './migration_relocation';
import type {SourceLocation} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import {documentUriBase,type GraphScope,type ReferenceGraph} from './reference_graph';

export type CapturedMarkdown=Readonly<{
    original:SourceLocation;
    owner:SourceLocation;
    value:string;
    base:string;
    namespace:string;
    scope:GraphScope;
}>;
type Mapped=(original:SourceLocation,namespace:string,scope:GraphScope)=>readonly SourceLocation[];
type Target=Readonly<{source:CapturedMarkdown;location:SourceLocation;scope:GraphScope;context:ReferenceGraph;value:string}>;
const key=(location:SourceLocation)=>JSON.stringify([location.resource,location.pointer]);
function description(graph:ReferenceGraph,scope:GraphScope) {
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    return typeof value?.description==='string'&&richTextField(scope.kind,scope.family,value,'description',segments(scope.pointer).at(-1)??'',graph.allowsReference(scope))
        ?doc.dataNode(scope.pointer+'/description'):undefined;
}

/** Capture rendered context before conversion changes identities or hoists an
 * object. Physical scalar provenance does not replace a logical URI base. */
export function captureMigrationMarkdown(graph:ReferenceGraph,issue:MigrationIssue,contexts:readonly ReferenceGraph[]=[graph]):readonly CapturedMarkdown[] {
    const captured:CapturedMarkdown[]=[];
    for(const context of contexts)for(const scope of context.entryScopes()){
        const field=description(context,scope);if(!field)continue;
        const original={resource:scope.resource,pointer:scope.pointer+'/description'};
        try{
            if(relativeMarkdownDestinations(field.value).length)captured.push({
                original,owner:{resource:scope.resource,pointer:scope.pointer},value:field.value,
                base:documentUriBase(context,scope),namespace:context.root,scope,
            });
            if(captured.length>200000)throw new SourceError('limit.migration.markdown','Documentation ownership exceeds 200000 captured rendering contexts');
        }catch(error){
            if(!(error instanceof SourceError))throw error;
            issue({...original,original},error.code,error.message,'source-incomplete');
        }
    }
    return captured;
}

function targets(captured:readonly CapturedMarkdown[],graph:ReferenceGraph,mapped:Mapped,issue:MigrationIssue,contexts:readonly ReferenceGraph[],namespaces:ReadonlyMap<string,string>):Target[] {
    const owners=new Map<string,{graph:ReferenceGraph;scope:GraphScope}[]>(),result:Target[]=[];
    for(const context of contexts)for(const scope of context.entryScopes()){
        const field=description(context,scope);if(!field)continue;
        const identity=key({resource:scope.resource,pointer:scope.pointer+'/description'}),values=owners.get(identity)??[];
        values.push({graph:context,scope});owners.set(identity,values);
    }
    for(const source of captured){
        let matched=false;
        for(const location of mapped(source.original,source.namespace,source.scope)){
            const field=graph.docs.get(location.resource)?.dataNode(location.pointer);
            const candidates=field?owners.get(key(location))??[]:[];
            const namespace=namespaces.get(source.namespace)??source.namespace;
            const rendered=candidates.filter(({graph:context})=>context.root===namespace);
            const matching=rendered.filter(({scope})=>scope.kind===source.scope.kind);
            const selected=matching.length?matching:rendered;
            if(!selected.length||typeof field?.value!=='string'){
                continue;
            }
            matched=true;
            for(const {graph:context,scope}of selected)result.push({source,location,scope,context,value:field.value});
        }
        if(!matched)issue({...source.original,original:source.original},'migration.description.context','The original documentation has no proved surviving rendered context','implementation');
    }
    return result;
}

export type PlannedMarkdown=Readonly<{field:RelocationField;source:CapturedMarkdown;kind:string;namespace:string;bases:readonly string[]}>;

export type PlannedMarkdownTarget=Readonly<{
 source:CapturedMarkdown;location:SourceLocation;kind:string;namespace:string;
 bases:readonly string[];value:string;literal:boolean;
}>;

function planMarkdownTargets(targets:readonly PlannedMarkdownTarget[],issue:MigrationIssue):readonly PlannedMarkdown[] {
 const desired=new Map<string,PlannedMarkdown[]>();
 for(const target of targets){
  const {source}=target,finding={...target.location,original:source.original};
  if(target.value!==source.value){issue(finding,'migration.description.context','The documentation text changed before its URI mapping could be established','implementation');continue;}
  try{
   const value=relocateSharedMarkdownLinks(source.value,target.bases.map(to=>({from:source.base,to})));
   if(value!==source.value&&target.literal){
    issue(finding,'migration.description.literal-context','This rendered description is also literal data; its occurrences need separate context ownership','implementation');continue;
   }
   const previous=desired.get(key(target.location));
   if(previous&&previous[0].field.value!==value){issue(finding,'migration.description.shared-context','One shared Markdown scalar needs different destination spellings for its surviving contexts','implementation');continue;}
   const field:RelocationField=Object.freeze({source:source.original,output:target.location,value,kind:'value'});
   const plans=previous??[];
   if(!plans.some(plan=>plan.kind===target.kind&&plan.namespace===target.namespace&&JSON.stringify(plan.bases)===JSON.stringify(target.bases)))
    plans.push(Object.freeze({field,source,kind:target.kind,namespace:target.namespace,bases:Object.freeze([...target.bases])}));
   desired.set(key(target.location),plans);
  }catch(error){
   if(!(error instanceof SourceError))throw error;
   issue(finding,error.code,error.message,error.code.startsWith('limit.')||error.code==='migration.description.uri'?'source-incomplete':'implementation');
  }
 }
 return Object.freeze([...desired.values()].flat());
}

/** Final occurrences provide their actual native role and URI bases. No
 * working target document or semantic graph is acquired to rediscover them.
 * The actual emitted graph is checked separately by proveMigrationMarkdown. */
export function planCapturedMigrationMarkdown(captured:readonly CapturedMarkdown[],targets:readonly PlannedMarkdownTarget[],issue:MigrationIssue):readonly PlannedMarkdown[] {
 const surviving=new Set(targets.map(target=>target.source));
 for(const source of captured)if(!surviving.has(source))
  issue({...source.original,original:source.original},'migration.description.context','The original documentation has no proved surviving rendered context','implementation');
 return planMarkdownTargets(targets,issue);
}

/** Transitional target acquisition for unported families. It delegates the
 * complete relocation/shape/literal/conflict proof to the same pure planner. */
export function planMigrationMarkdown(captured:readonly CapturedMarkdown[],graph:ReferenceGraph,mapped:Mapped,issue:MigrationIssue,
 location:(source:SourceLocation)=>SourceLocation,bases:(context:ReferenceGraph,scope:GraphScope)=>readonly string[],
 contexts:readonly ReferenceGraph[],namespaces:ReadonlyMap<string,string>):readonly PlannedMarkdown[] {
 const planned:PlannedMarkdownTarget[]=[],inputs=new Map<string,SourceLocation>();
 for(const target of targets(captured,graph,mapped,issue,contexts,new Map())){
  try{
   const output=location(target.location);inputs.set(key(output),target.location);
   planned.push({source:target.source,location:output,kind:target.scope.kind,namespace:namespaces.get(target.source.namespace)!,
    bases:bases(target.context,target.scope),value:target.value,literal:target.context.literalContainer(target.location.resource,target.location.pointer)!==undefined});
  }catch(error){
   if(!(error instanceof SourceError))throw error;
   issue({...target.location,original:target.source.original},error.code,error.message,error.code.startsWith('limit.')||error.code==='migration.description.uri'?'source-incomplete':'implementation');
  }
 }
 return Object.freeze(planMarkdownTargets(planned,issue).map(plan=>Object.freeze({...plan,field:Object.freeze({...plan.field,source:inputs.get(key(plan.field.output))!})})));
}

/** Planning already proves the complete CommonMark tree and destinations.
 * Final parsed bytes must contain that exact string in the actual rendered
 * role and one of its proved publication/reopen bases. */
export function proveMigrationMarkdown(planned:readonly PlannedMarkdown[],contexts:readonly ReferenceGraph[],issue:MigrationIssue):void {
 for(const item of planned){
  const graph=contexts.find(graph=>graph.root===item.namespace),at=item.field.output,parent=at.pointer.slice(0,at.pointer.lastIndexOf('/'));
  const scope=graph?.scopeAs(at.resource,parent,item.kind),value=scope&&description(graph!,scope);
  if(!scope||!graph!.isEntryUse(scope)||!value||value.value!==item.field.value||!item.bases.includes(documentUriBase(graph!,scope)))
   issue({...at,original:item.source.original},'migration.description.relative-links','The emitted documentation has no complete source-context-preserving destination proof','implementation');
 }
}
