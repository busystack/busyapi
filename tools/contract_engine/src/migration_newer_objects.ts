import { escape, SourceError } from './document';
import type { ReferenceGraph, GraphScope, GraphReference } from './reference_graph';
import type { SourceLocation } from './source_plan';
import type { MigrationIssue } from './migration_schema';
import { MigrationSchemaProofs } from './migration_schema_proofs';
import { FiniteMigrationDomain } from './migration_finite_domain';
import { SchemaPropertyRequirements } from './schema_property_requirements';
import { runtimeMediaKind } from './runtime_media';
import { type MigrationMediaOccurrence } from './migration_media_objects';
import { PositionalEncodingEquivalence, type PositionalEncodingProof } from './migration_positional_encoding';
import { NamedMultipartEquivalence, type NamedMultipartProof } from './migration_named_multipart';

type Preserve=Readonly<{scope:GraphScope;layout:'array-item'|'response-header'}>;
export type MigrationNewerNative=Readonly<{
 context:ReferenceGraph;scope:GraphScope;retired:readonly SourceLocation[];
 values:readonly Readonly<{source:SourceLocation;value:unknown}>[];preserve:readonly Preserve[];
}>;
export type MigrationNewerXml=Readonly<{
 context:ReferenceGraph;scope:GraphScope;schema:GraphScope;retireOnly:boolean;
 attribute?:boolean;wrapped?:boolean;arrayType?:true;
}>;
export type MigrationNewerDiscriminator=Readonly<{
 context:ReferenceGraph;scope:GraphScope;fallback:SourceLocation;reference?:GraphReference;target?:GraphScope;
 names:readonly string[];explicitNames:readonly string[];
}>;
export type MigrationNewerEncoding=Readonly<{
 source:SourceLocation;empty:boolean;inactive:boolean;positional?:PositionalEncodingProof;preserve:readonly Preserve[];
}>;
export type MigrationNewerMedia=Readonly<{
 context:ReferenceGraph;scope:GraphScope;occurrence?:MigrationMediaOccurrence;types:readonly string[];
 item?:Readonly<{mode:'inactive'|'sequence';schema?:GraphScope;item:GraphScope}>;
 named?:NamedMultipartProof&Readonly<{qualifiedTarget:string}>;encoding:readonly MigrationNewerEncoding[];
}>;
export type MigrationNewerObjectsPlan=Readonly<{
 native:readonly MigrationNewerNative[];xml:readonly MigrationNewerXml[];
 discriminators:readonly MigrationNewerDiscriminator[];media:readonly MigrationNewerMedia[];
 pathItems:readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[];
}>;
const key=(scope:SourceLocation)=>JSON.stringify([scope.resource,scope.pointer]);
const field=(scope:SourceLocation,name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
const inside=(scope:SourceLocation,parent:SourceLocation)=>scope.resource===parent.resource&&scope.pointer.startsWith(parent.pointer+'/');

/** Native applicability is qualified against original entry uses. The final
 * compiler consumes these facts without materializing media aliases, moving
 * children, or creating temporary holders to rediscover their coordinates. */
export function planNewerObjects(graphs:readonly ReferenceGraph[],families:readonly string[],target:string,
 inventory:ReadonlyMap<ReferenceGraph,readonly MigrationMediaOccurrence[]>,issue:MigrationIssue):MigrationNewerObjectsPlan {
 const native:MigrationNewerNative[]=[],xml:MigrationNewerXml[]=[],discriminators:MigrationNewerDiscriminator[]=[],media:MigrationNewerMedia[]=[],pathItems:MigrationNewerObjectsPlan['pathItems'][number][]=[];
 let work=0;
 for(const graph of graphs){
  const scopes=[...graph.entryScopes()];
  const defaultMappings=new Map<GraphScope,GraphReference>();
  for(const reference of graph.entryReferences())if(reference.connection==='discriminator'&&reference.keyword==='defaultMapping'){
   const owner=graph.referenceOwner(reference);if(owner)defaultMappings.set(owner,reference);
  }
  for(const scope of scopes){
   if(!families.includes(scope.family))continue;
   if(target==='3.0'&&scope.kind==='path-item'&&/^\/components\/pathItems\/[^/]+$/.test(scope.pointer))
    pathItems.push(Object.freeze({context:graph,scope}));
   const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
   if(!value||typeof value!=='object')continue;
   const retired:SourceLocation[]=[],values:{source:SourceLocation;value:unknown}[]=[],preserve:Preserve[]=[];
   const retire=(name:string)=>{
    const source=field(scope,name),schema=graph.scopeAs(source.resource,source.pointer,'schema');retired.push(source);
    if(schema&&graph.isEntryUse(schema))preserve.push(Object.freeze({scope:schema,layout:'array-item'}));
   };
   if(target==='2.0'&&scope.kind==='components'&&Object.keys(value.callbacks??{}).length)
    issue(field(scope,'callbacks'),'migration.components.callbacks','Swagger has no reusable Callback Object category','target-representation');
   if(scope.kind==='root'&&['2.0','3.0'].includes(target)){
    if(!Object.hasOwn(value,'paths'))values.push({source:field(scope,'paths'),value:{}});
    if(Object.hasOwn(value,'webhooks')){
     if(Object.keys(value.webhooks).length)issue(field(scope,'webhooks'),'migration.webhooks','The target has no independent Webhook entry category; callback or ordinary route placement would change invocation semantics','target-representation');
     else retire('webhooks');
    }
   }
   if(['2.0','3.0'].includes(target)&&['3.1','3.2'].includes(scope.family)){
    if(scope.kind==='info'&&Object.hasOwn(value,'summary')){
     if(value.summary===value.title)retire('summary');
     else issue(field(scope,'summary'),'migration.info.summary','The target Info Object has no separate display summary','target-representation');
    }
    if(scope.kind==='license'&&Object.hasOwn(value,'identifier'))issue(field(scope,'identifier'),'migration.license.identifier','The target License Object has no SPDX identifier field; no captured equivalent license URL is established','unavailable-proof');
   }
   if(scope.family==='3.2'&&target!=='3.2'){
    if(scope.kind==='path-item'&&Object.hasOwn(value,'additionalOperations')){
     if(Object.keys(value.additionalOperations).length)issue(field(scope,'additionalOperations'),'migration.operation.additional','The older target has no slot for these case-sensitive additional HTTP methods','target-representation');
     else retire('additionalOperations');
    }
    if(scope.kind==='server'&&Object.hasOwn(value,'name'))issue(field(scope,'name'),'migration.server.name',
     'The older Server representation has no independently named Server choice; a description cannot preserve that label field','target-representation');
    if(scope.kind==='tag'){
     if(Object.hasOwn(value,'summary')){
      if(value.summary===value.name)retire('summary');
      else issue(field(scope,'summary'),'migration.tag.summary','The target has no separate Tag display summary; changing the tag name would change its implicit operation connections','target-representation');
     }
     for(const name of ['kind','parent'])if(Object.hasOwn(value,name))issue(field(scope,name),'migration.tag.'+name,
      name==='parent'?'The target has no standard Tag parent relationship':'The target has no machine-readable Tag kind category','target-representation');
    }
    if(scope.kind==='xml'&&Object.hasOwn(value,'nodeType')){
     const parent=graph.scopeAs(scope.resource,scope.pointer.slice(0,-4),'schema');
     const proofs=new MigrationSchemaProofs(graph);
     if(!parent)issue(field(scope,'nodeType'),'migration.xml.owner','No captured Schema Object establishes XML node applicability','unavailable-proof');
     else if(proofs.validationConstant(parent)===false){
      retire('nodeType');xml.push(Object.freeze({context:graph,scope,schema:parent,retireOnly:true}));
     }else{
      const domains=proofs.domains(parent),array=domains.size===1&&domains.has('array'),nonArray=!domains.has('array');
      if(value.nodeType==='attribute'&&nonArray&&!domains.has('object')||value.nodeType==='element'&&(array||nonArray)||value.nodeType==='none'&&array){
       retire('nodeType');xml.push(Object.freeze({context:graph,scope,schema:parent,retireOnly:false,
        attribute:value.nodeType==='attribute',...(array?{wrapped:value.nodeType==='element',arrayType:true as const}:{})}));
      }else issue(field(scope,'nodeType'),'migration.xml.node-type',
       ['text','cdata'].includes(value.nodeType)?'The older XML Object cannot model a distinct text or CDATA node':
       value.nodeType==='none'?'No older XML field removes this non-array node while retaining its children':
       'The array-versus-element domain is not established for this XML wrapping instruction',
       ['text','cdata','none'].includes(value.nodeType)?'target-representation':'unavailable-proof');
     }
    }
    if(scope.kind==='discriminator'&&Object.hasOwn(value,'defaultMapping')){
     const parent=graph.scopeAs(scope.resource,scope.pointer.slice(0,-14),'schema');let names:readonly string[]|undefined;
     if(parent&&new SchemaPropertyRequirements(graph).requires(parent,value.propertyName)){
      const proofs=new MigrationSchemaProofs(graph),finite=new FiniteMigrationDomain(graph);
      for(const part of proofs.conjuncts(parent)){
       const property=graph.scopeAs(part.resource,part.pointer+'/properties/'+escape(value.propertyName),'schema'),domain=property&&finite.values(property);
       if(domain){const parsed=domain.map(raw=>JSON.parse(raw) as unknown);if(parsed.every((name):name is string=>typeof name==='string')){names=Object.freeze(parsed);break;}}
      }
     }
     if(names){
      const reference=defaultMappings.get(scope);
      const explicitNames=names.filter(name=>!Object.hasOwn(value.mapping??{},name)&&!graph.docs.get(graph.root)!.dataNode('/components/schemas/'+escape(name)));
      discriminators.push(Object.freeze({context:graph,scope,fallback:field(scope,'defaultMapping'),reference,
       target:reference?.resolution==='resolved'?graph.scopeAs(reference.targetResource!,reference.targetPointer!,'schema'):undefined,names,explicitNames:Object.freeze(explicitNames)}));
     }else issue(field(scope,'defaultMapping'),'migration.discriminator.fallback','The older Discriminator Object has no fallback mapping for absent or unmapped values; no exhaustive inactive-fallback certificate was established','unavailable-proof');
    }
    if(scope.kind==='security'){
     if(Object.hasOwn(value,'deprecated')){
      if(value.deprecated===false)retire('deprecated');
      else issue(field(scope,'deprecated'),'migration.security.deprecated','The older Security Scheme Object has no standard deprecation instruction','target-representation');
     }
     if(Object.hasOwn(value,'oauth2MetadataUrl'))issue(field(scope,'oauth2MetadataUrl'),'migration.security.metadata','The older Security Scheme Object cannot retain OAuth authorization-server metadata discovery','target-representation');
    }
    if(scope.kind==='oauth-flows'&&Object.hasOwn(value,'deviceAuthorization'))issue(field(scope,'deviceAuthorization'),'migration.security.device-authorization','The older OAuth Flows Object has no device authorization grant','target-representation');
   }
   if(retired.length||values.length)native.push(Object.freeze({context:graph,scope,retired:Object.freeze(retired),values:Object.freeze(values.map(value=>Object.freeze(value))),preserve:Object.freeze(preserve)}));
  }
  if(target==='3.2'||!families.includes('3.2'))continue;
  const encodings=scopes.filter(scope=>scope.family==='3.2'&&scope.kind==='encoding');
  const nested=new Map<string,GraphScope[]>(),coveredMedia=new Set<string>(),coveredEncoding=new Set<string>();
  for(const scope of encodings){
   let pointer=scope.pointer.slice(0,scope.pointer.lastIndexOf('/'));
   while(pointer){
    const parent=graph.scopeAs(scope.resource,pointer,'media');
    if(parent){const identity=key(parent),children=nested.get(identity)??[];children.push(scope);nested.set(identity,children);break;}
    pointer=pointer.slice(0,pointer.lastIndexOf('/'));
   }
  }
  const preserveChildren=(source:SourceLocation)=>{
   const children=scopes.filter(child=>inside(child,source)),preserved:Preserve[]=[];
   const headers=children.filter(child=>child.kind==='header');
   const headerRoots=headers.filter(child=>!headers.some(parent=>parent!==child&&inside(child,parent)));
   work+=children.length;
   if(work>200000)throw new SourceError('limit.migration.media-objects','Inactive encoding ownership exceeds 200000 captured descendants');
   for(const child of headerRoots)preserved.push(Object.freeze({scope:child,layout:'response-header'}));
   const schemas=children.filter(child=>child.kind==='schema'&&!headerRoots.some(header=>key(child)===key(header)||inside(child,header)));
   for(const child of schemas)if(!schemas.some(parent=>parent!==child&&inside(child,parent)))preserved.push(Object.freeze({scope:child,layout:'array-item'}));
   return Object.freeze(preserved);
  };
  const planMedia=(scope:GraphScope,types:readonly string[],occurrence?:MigrationMediaOccurrence)=>{
   const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;if(!value||typeof value!=='object')return;
   const application=occurrence&&key(occurrence.use)!==key(occurrence.definition)?occurrence.use:undefined;
   const modelLocation=(name?:string)=>application??(name?field(scope,name):scope);
   const qualifiedTarget=target==='2.0'?'3.1':target;
   const named=scope.kind==='media'&&['3.0','3.1'].includes(qualifiedTarget)&&(value.prefixEncoding!==undefined||value.itemEncoding!==undefined)&&
    types.some(type=>type.split(';')[0].trim().toLowerCase()==='multipart/form-data')?
    Object.freeze({...new NamedMultipartEquivalence(graph).prove(occurrence?.use??scope,types,qualifiedTarget),qualifiedTarget}):undefined;
   let item:MigrationNewerMedia['item'];
   if(scope.kind==='media'&&Object.hasOwn(value,'itemSchema')&&!named?.certificate){
    const itemScope=graph.scopeAs(scope.resource,scope.pointer+'/itemSchema','schema'),kinds=types.map(type=>runtimeMediaKind(type));
    if(!itemScope){issue(field(scope,'itemSchema'),'migration.media.item-owner','No captured item Schema Object is available','unavailable-proof');return;}
    if(!types.length||types.every((type,index)=>!type.includes('*')&&['json','text'].includes(kinds[index])))item={mode:'inactive',item:itemScope};
    else if(kinds.some((kind,index)=>!['json-lines','json-sequence','event-stream'].includes(kind)&&!types[index].split(';')[0].trim().toLowerCase().startsWith('multipart/'))){
     issue(modelLocation('itemSchema'),'migration.media.item-model','No captured sequential media model establishes an equivalent older whole-content array schema for this item constraint','unavailable-proof');return;
    }else item={mode:'sequence',schema:graph.scopeAs(scope.resource,scope.pointer+'/schema','schema'),item:itemScope};
   }
   if(scope.kind==='media'&&types.some(type=>type.includes('*'))&&(value.prefixEncoding!==undefined||value.itemEncoding!==undefined)){
    issue(modelLocation(),'migration.encoding.media-context','A media range does not establish one positional multipart interpretation','unavailable-proof');return;
   }
   const inactiveMedia=scope.kind==='media'&&(!types.length||types.every(type=>!type.includes('*')&&!type.split(';')[0].trim().toLowerCase().startsWith('multipart/')&&type.split(';')[0].trim().toLowerCase()!=='application/x-www-form-urlencoded'));
   const encoding:MigrationNewerEncoding[]=[];
   for(const name of ['prefixEncoding','itemEncoding',...(scope.kind==='encoding'||inactiveMedia?['encoding']:[])])if(Object.hasOwn(value,name)){
    if(named?.certificate&&(name==='prefixEncoding'||name==='itemEncoding'))continue;
    const rules=name==='prefixEncoding'?value[name]:name==='encoding'?Object.values(value[name]):[value[name]];
    const empty=rules.every((rule:unknown)=>rule!==null&&typeof rule==='object'&&Object.keys(rule).length===0);
    const inactive=inactiveMedia||types.length>0&&types.every(type=>!type.split(';')[0].trim().toLowerCase().startsWith('multipart/')&&!type.includes('*'));
    const defaultModel=scope.kind==='media'&&(value.schema!==undefined||value.itemSchema!==undefined);
    const positional=scope.kind==='media'&&(name==='prefixEncoding'||name==='itemEncoding')&&(!empty||defaultModel)&&!inactive?
     new PositionalEncodingEquivalence(graph).prove(scope,name,types,target,occurrence?.use??scope):undefined;
    if(empty&&!defaultModel||inactive||positional?.equivalent){
     const source=field(scope,name),preserve=(inactive||positional?.equivalent)&&!empty?preserveChildren(source):Object.freeze([]);
     encoding.push(Object.freeze({source,empty,inactive,positional,preserve}));
    }else issue(modelLocation(name),'migration.encoding.'+name,named?.reason??positional?.reason??'No captured part-shape certificate maps these positional or nested encoding instructions into the older named Encoding representation',named?.classification??positional?.classification??'unavailable-proof');
   }
   if(item||named||encoding.length)media.push(Object.freeze({context:graph,scope,occurrence,types:Object.freeze([...types]),...(item?{item:Object.freeze(item)}:{}),named,encoding:Object.freeze(encoding)}));
  };
  for(const occurrence of inventory.get(graph)!){
   if(occurrence.definition.family!=='3.2')continue;
   coveredMedia.add(key(occurrence.definition));planMedia(occurrence.definition,[occurrence.mediaType],occurrence);
   for(const scope of nested.get(key(occurrence.definition))??[]){
    coveredEncoding.add(key(scope));const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
    planMedia(scope,typeof value.contentType==='string'?value.contentType.split(',').map((type:string)=>type.trim()):[],occurrence);
   }
  }
  for(const scope of scopes)if(scope.family==='3.2'&&scope.kind==='media'&&!coveredMedia.has(key(scope)))planMedia(scope,[]);
  for(const scope of encodings)if(!coveredEncoding.has(key(scope))){
   const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
   planMedia(scope,typeof value.contentType==='string'?value.contentType.split(',').map((type:string)=>type.trim()):[]);
  }
 }
 return Object.freeze({native:Object.freeze(native),xml:Object.freeze(xml),discriminators:Object.freeze(discriminators),media:Object.freeze(media),pathItems:Object.freeze(pathItems)});
}
