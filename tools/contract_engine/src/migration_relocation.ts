import {posix} from 'node:path';
import {componentLocation} from './authoring';
import {escape,segments,SourceError} from './document';
import {documentUriOccurrences} from './document_uris';
import {serverTemplate} from './derived_bundle';
import {migrationReferenceUses,migrationScopeUses} from './migration_documents';
import {modernFamily,defaultSchemaDialect,type Specification} from './specification';
import {implicitNameReference,pointerFragment,resolveUri,type ReferenceGraph,type GraphScope} from './reference_graph';
import type {SourceLocation} from './source_plan';
import type {MigrationDefaultMapping} from './migration_discriminator_defaults';

export type RelocationField=Readonly<{source:SourceLocation;output:SourceLocation;value:unknown;kind:'value'|'name'}>;
type Coordinates=Readonly<{location:(source:SourceLocation)=>SourceLocation;sourcePointer:(resource:string,pointer:string)=>string;scope:(graph:ReferenceGraph,source:GraphScope)=>GraphScope;bases:(graph:ReferenceGraph,source:GraphScope)=>readonly string[]}>;
const key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);
const rootIdentity=(graph:ReferenceGraph,resource:string,ids:ReadonlyMap<string,string>):string=>{
 const value=graph.docs.get(resource)!.root.value,scope=graph.scope(resource,'');
 return graph.specifications.get(resource)?.family==='3.2'&&typeof value?.$self==='string'||scope.kind==='schema'&&modernFamily(scope.family)&&typeof value?.$id==='string'
  ?scope.base:ids.get(resource)!;
};

/** Captured meaning plus a final retrieval address determines an output base.
 * This constructs an address; final ordinary graphs still prove the binding. */
export function relocationScope(graph:ReferenceGraph,scope:GraphScope,ids:ReadonlyMap<string,string>):GraphScope {
 const data=graph.docs.get(scope.resource)!.root.value;
 const fixed=scope.baseOrigin==='schema'||graph.specifications.get(scope.resource)?.family==='3.2'&&typeof data?.$self==='string';
 return {...scope,resource:ids.get(scope.resource)!,base:scope.kind==='server'?ids.get(scope.resource)!:fixed?scope.base:ids.get(scope.resource)!};
}
/** Publication and manifest reopening can use different retrieval identities
 * for a native role in an identified schema document. A spelling must retain
 * its meaning under both; the declarations themselves remain unchanged. */
export function relocationBases(graph:ReferenceGraph,scope:GraphScope,ids:ReadonlyMap<string,string>):readonly string[] {
 const planned=relocationScope(graph,scope,ids).base;
 return [...new Set([planned,...(scope.baseOrigin==='document'?[rootIdentity(graph,scope.resource,ids)]:[])])];
}
export function migrationReferenceAddress(target:string,from:string,fragment:string,excluded?:ReadonlySet<string>,absolute=false):string {
 const destination=new URL(target),origin=new URL(from);destination.hash='';origin.hash='';
 let value:string;
 if(!absolute&&destination.href===origin.href)value=fragment;
 else if(!absolute&&destination.protocol===origin.protocol&&destination.host===origin.host&&['file:','http:','https:'].includes(destination.protocol)){
  let path=posix.relative(posix.dirname(origin.pathname),destination.pathname)||posix.basename(destination.pathname);
  if(destination.pathname.endsWith('/'))path=(path||'.')+'/';
  value=(path.split('/')[0].includes(':')?'./':'')+path+destination.search+fragment;
 }else value=destination.href+fragment;
 if(!excluded?.has(value))return value;
 // Prefixing a fragment with ./ would select the containing directory.
 // First name the same document, then use redundant path segments.
 if(value.startsWith('#'))value=posix.basename(destination.pathname)+destination.search+fragment;
 if(!/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)){
  while(excluded.has(value)&&value.length+2<=65536)value='./'+value;
 }else if(['file:','http:','https:'].includes(destination.protocol)){
  const at=destination.pathname.lastIndexOf('/')+1,prefix=destination.protocol+'//'+destination.host+destination.pathname.slice(0,at),tail=destination.pathname.slice(at)+destination.search+fragment;
  let dots='./';while(excluded.has(prefix+dots+tail)&&prefix.length+dots.length+tail.length+2<=65536)dots+='./';
  value=prefix+dots+tail;
 }
 if(excluded.has(value))throw new SourceError('migration.reference.relocation','A captured reference has no distinct final output spelling');
 return value;
}

/** Relocation has no structural working copy. Every field names its captured
 * occurrence and final output occurrence before any source bytes are emitted. */
export function planMigrationRelocation(graphs:readonly ReferenceGraph[],ids:ReadonlyMap<string,string>,target:Specification,
 schemaResources:ReadonlySet<string>,defaultMappings:readonly MigrationDefaultMapping[]=[],configurationNames:ReadonlySet<string>=new Set()):Readonly<{fields:readonly RelocationField[];coordinates:Coordinates}> {
 const values=new Map<string,{source:SourceLocation;value:unknown}>(),names=new Map<string,{source:SourceLocation;name:string}>();
 const value=(source:SourceLocation,next:unknown)=>{
  const previous=values.get(key(source));
  const range=graphs[0].docs.get(source.resource)!.dataNode(source.pointer)?.range??graphs[0].docs.get(source.resource)!.root.range;
  if(previous&&JSON.stringify(previous.value)!==JSON.stringify(next))throw new SourceError('migration.reference.binding','One captured field requires different final output values',range,'unsupported',{...source,range});
  values.set(key(source),{source,value:next});
 };
 const scopeAt=(graph:ReferenceGraph,scope:GraphScope)=>relocationScope(graph,scope,ids);
 const basesAt=(graph:ReferenceGraph,scope:GraphScope)=>relocationBases(graph,scope,ids);
 const groups=new Map<string,Set<string>>(),schemaNames=new Set<string>(),securityNames=new Set<string>();
 for(const graph of graphs){
  for(const [container,names]of [[componentLocation('schemas',graph.family),schemaNames],[componentLocation('securitySchemes',graph.family),securityNames]] as const)
   for(const name of graph.docs.get(graph.root)!.dataNode(container)?.children.keys()??[])names.add(name);
  for(const [resource,specification]of graph.specifications){
   value({resource,pointer:target.declaration==='swagger'?'/swagger':'/openapi'},target.declaredVersion);
   const root=graph.docs.get(resource)!.root;
   if(specification.family!=='2.0'&&(!root.children.has('servers')||Array.isArray(root.value.servers)&&!root.value.servers.length))
    value({resource,pointer:'/servers'},[{url:resolveUri('/',graph.retrievals.get(resource)!).href}]);
  }
 }
 for(const {graph,scope}of migrationScopeUses(graphs)){
  const data=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
  if(scope.kind==='schema'&&typeof data?.$id==='string')value({...scope,pointer:scope.pointer+'/$id'},scope.base);
  if(scope.kind==='root'&&scope.family==='3.2'&&typeof data?.$self==='string')value({...scope,pointer:'/$self'},scope.base);
  if(scope.kind==='server'&&typeof data?.url==='string')value({...scope,pointer:scope.pointer+'/url'},serverTemplate(data.url,graph.retrievals.get(scope.resource)!,data.variables,{resource:scope.resource,pointer:scope.pointer+'/url',range:graph.docs.get(scope.resource)!.dataNode(scope.pointer+'/url')!.range}));
 }
 for(const graph of graphs)for(const occurrence of documentUriOccurrences(graph))if(!['server','example'].includes(occurrence.scope.kind)&&graph.isEntryUse(occurrence.scope))
  value({resource:occurrence.scope.resource,pointer:occurrence.pointer},resolveUri(occurrence.value,occurrence.scope.base).href);
 for(const resource of schemaResources)if(modernFamily(target.family))value({resource,pointer:'/$schema'},defaultSchemaDialect(target.family));
 const plannedReference=(graph:ReferenceGraph,owner:GraphScope,destination:GraphScope,excluded?:ReadonlySet<string>,anchor?:string):string=>{
  const from=scopeAt(graph,owner),to=scopeAt(graph,destination);
  const canonical=to.kind==='schema'&&(owner.resource===destination.resource&&to.baseOrigin==='schema'||from.kind==='schema'&&
      (from.base===to.base||from.base!==scopeAt(graph,graph.scope(owner.resource,'')).base));
  const base=anchor!==undefined||canonical?to.base:rootIdentity(graph,destination.resource,ids);
  const fragment=anchor!==undefined?'#'+encodeURIComponent(anchor):pointerFragment(canonical?to.pointer.slice(to.resourcePointer.length):to.pointer);
  return migrationReferenceAddress(base,from.base,fragment,excluded,basesAt(graph,owner).length>1);
 };
 for(const plan of defaultMappings)value(plan.field,plannedReference(plan.graph,plan.owner,plan.target,schemaNames));
 for(const {graph,reference}of migrationReferenceUses(graphs)){
  if(reference.resolution!=='resolved'||reference.connection==='operationId'||reference.connection==='security'&&implicitNameReference(reference))continue;
  if(reference.connection&& !['security','discriminator','operationRef'].includes(reference.connection)||!reference.connection&&!['$ref','$dynamicRef'].includes(reference.keyword))continue;
  const owner=graph.referenceOwner(reference)??reference,destination=graph.scopeAs(reference.targetResource!,reference.targetPointer!,reference.kind);
  if(!destination){const range=graph.docs.get(reference.resource)!.dataNode(reference.pointer)!.range;throw new SourceError('migration.reference.owner','A captured reference has no typed final output occurrence',range,'unsupported',{...reference,range});}
  const field={resource:reference.resource,pointer:reference.pointer+'/'+escape(reference.keyword)};
  if(reference.connection==='discriminator'&&implicitNameReference(reference)){value(field,reference.value);continue;}
  const security=reference.connection==='security',dynamic=reference.keyword==='$dynamicRef'&&reference.dynamic!==undefined;
  let excluded:ReadonlySet<string>|undefined=reference.connection==='discriminator'?schemaNames:undefined;
  if(security){
   const group=key(owner),occupied=groups.get(group)??new Set(graph.docs.get(owner.resource)!.dataNode(owner.pointer)!.children.keys());
   occupied.delete(reference.keyword);
   const previous=names.get(key(field));if(previous)occupied.delete(previous.name);
   groups.set(group,occupied);
   const all=groups.get('configuration-values')??new Set<string>(),same=groups.get('configuration-binding:'+JSON.stringify(reference.value))??new Set<string>();
   groups.set('configuration-values',all);groups.set('configuration-binding:'+JSON.stringify(reference.value),same);
   excluded=new Set([...securityNames,...occupied,...[...configurationNames].filter(name=>name!==reference.value),...[...all].filter(name=>!same.has(name))]);
  }
  let next:string;
  try{next=plannedReference(graph,owner,destination,excluded,dynamic?reference.dynamic!.anchor:undefined);}
  catch(error){if(error instanceof SourceError&&!error.source){const range=graph.docs.get(field.resource)!.dataNode(field.pointer)!.range;error.source={...field,range};}throw error;}
  if(security){
   const previous=names.get(key(field));if(previous&&previous.name!==next){const range=graph.docs.get(field.resource)!.dataNode(field.pointer)!.range;
    throw new SourceError('migration.reference.binding','One captured security field requires different final output spellings',range,'unsupported',{...field,range});}
   groups.get(key(owner))!.add(next);
   groups.get('configuration-values')!.add(next);groups.get('configuration-binding:'+JSON.stringify(reference.value))!.add(next);
   names.set(key(field),{source:field,name:next});
  }
  else value(field,next);
 }
 const translate=(resource:string,pointer:string,inverse=false):string=>{
  let at=pointer;
  while(at){
   const replacement=inverse?[...names.values()].find(item=>item.source.resource===resource&&item.source.pointer.slice(0,item.source.pointer.lastIndexOf('/'))+'/'+escape(item.name)===at):names.get(key({resource,pointer:at}));
   if(replacement){const parent=replacement.source.pointer.slice(0,replacement.source.pointer.lastIndexOf('/'));
    return (inverse?replacement.source.pointer:parent+'/'+escape(replacement.name))+pointer.slice(at.length);}
   at=at.slice(0,at.lastIndexOf('/'));
  }
  return pointer;
 };
 const location=(source:SourceLocation):SourceLocation=>({resource:ids.get(source.resource)!,pointer:translate(source.resource,source.pointer)});
 const fields:RelocationField[]=[...values.values()].map(item=>({...item,kind:'value',output:location(item.source)}));
 fields.push(...[...names.values()].map(item=>({source:item.source,output:location(item.source),value:item.name,kind:'name' as const})));
 return {fields:Object.freeze(fields),coordinates:{location,sourcePointer:(resource,pointer)=>translate(resource,pointer,true),scope:(graph,scope)=>({...scopeAt(graph,scope),pointer:translate(scope.resource,scope.pointer)}),bases:basesAt}};
}
