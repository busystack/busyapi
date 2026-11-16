import {createHash} from 'node:crypto';
import {segments,escape,RawJsonValue,SourceError} from './document';
import {mediaTypes} from './media_types';
import {FormSemantics,formContentType} from './form_semantics';
import {runtimeMediaKind} from './runtime_media';
import {runtimeBinaryMedia} from './runtime_binary';
import {type GraphScope,type ReferenceGraph} from './reference_graph';
import type {SourceLocation,SourcePlan} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import {modernFamily} from './specification';
import {ParameterSemantics} from './parameter_semantics';
import {swaggerMedia} from './swagger_operation';
import {migrationScopes,migrationScopeUses} from './migration_documents';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {MigrationSchemaOwners} from './migration_schema_owners';
import {MultipartEncoding,type MultipartSchemaStep} from './multipart_encoding';
import {projectSchemaReference} from './schema_reference_projection';
import {rawConstraintBlocker,rawConstraintProjection,rawContainerLiteralUnchanged,rawConstraintReason,type RawConstraintProjection} from './migration_binary_constraints';
import {BinaryConstraintProofs} from './migration_binary_proofs';
import {wholeBodyEncoding} from './whole_body_encoding';
import {migrationOperationUses} from './migration_operation_contexts';
import {migrationMediaOccurrences,type MigrationMediaOccurrence} from './migration_media_objects';
import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';

export type BinaryUse=Readonly<{kind:'body'|'part'|'data';representation?:'data'|'unknown';mediaType?:string;source:GraphScope;schema:GraphScope;path:readonly BinaryStep[]}>;
export type BinaryStep=Readonly<{property:string}>|'item'|'nested';
type Use=BinaryUse;
type Step=BinaryStep;
type Visit=Readonly<{scope:GraphScope;path:readonly Step[]}>;
const nestedApplication:readonly BinaryStep[]=Object.freeze(['nested']);
/** MIME part selection ends once the value is nested ordinary data. Reuse
 * that same finite classification in original discovery and output states. */
export function binaryApplicationPath(path:readonly BinaryStep[]):readonly BinaryStep[] {
    return path.includes('nested')||path.length>8||path.filter(step=>typeof step==='object').length>1?nestedApplication:path;
}
const rawApplicationPrefix=(path:readonly BinaryStep[],prefix:readonly BinaryStep[]):boolean=>
    !prefix.includes('nested')&&prefix.length<=path.length&&prefix.every((step,index)=>typeof step==='object'?
        typeof path[index]==='object'&&step.property===(path[index] as {property:string}).property:step===path[index]);
const identity=(scope:Pick<GraphScope,'resource'|'pointer'>)=>JSON.stringify([scope.resource,scope.pointer]);

/** Occurrence context comes from the canonical graph, not the schema's file
 * name or its reusable component name. A reference preserves the instance path;
 * properties/items change it. No resource acquisition occurs in this proof. */
export class BinaryUses {
    private readonly incoming=new Map<string,GraphScope[]>();
    private readonly swaggerUses=new Map<string,{mediaType:string;source:GraphScope}[]>();
    private readonly mediaUses=new Map<string,Readonly<{context:ReferenceGraph;occurrence:MigrationMediaOccurrence;
        forms:FormSemantics;transfers:MultipartEncoding}>[]>();
    readonly constraints:BinaryConstraintProofs;
    constructor(private readonly graph:ReferenceGraph,private readonly contexts:readonly ReferenceGraph[]=[graph],
        inventory?:ReadonlyMap<ReferenceGraph,readonly MigrationMediaOccurrence[]>){
        this.constraints=new BinaryConstraintProofs(graph);
        for(const edge of graph.references){
            const projection=projectSchemaReference(edge);
            if(projection.state!=='fixed')continue;
            const scope=graph.scopeAs(edge.resource,edge.pointer,'schema');
            if(!scope)continue;
            const key=identity(projection.target);
            const scopes=this.incoming.get(key)??[];
            scopes.push(scope);this.incoming.set(key,scopes);
        }
        let inspections=0,uses=0;
        const inspect=()=>{if(++inspections>2000000)throw new SourceError('limit.migration.binary','Swagger media discovery exceeds its bounded work');};
        const add=(owner:Pick<GraphScope,'resource'|'pointer'>,source:GraphScope,media:readonly string[])=>{
            const key=identity(owner),values=this.swaggerUses.get(key)??[];
            for(const mediaType of media){
                inspect();
                if(++uses>20000)throw new SourceError('limit.migration.binary','Swagger media discovery exceeds 20000 captured uses');
                values.push({source,mediaType});
            }
            this.swaggerUses.set(key,values);
        };
        for(const context of contexts){
            const forms=new FormSemantics(context),transfers=new MultipartEncoding(context);
            for(const occurrence of inventory?.get(context)??migrationMediaOccurrences(context))if(occurrence.schema){
                inspect();
                const key=identity(occurrence.schema),entries=this.mediaUses.get(key)??[];
                entries.push({context,occurrence,forms,transfers});this.mediaUses.set(key,entries);
            }
            const parameters=new ParameterSemantics(context);
            for(const operation of migrationOperationUses(context)){
                inspect();
                const source=graph.scope(operation.source.resource,operation.source.pointer);
                if(source.family!=='2.0')continue;
                for(const parameter of parameters.operation(source.resource,source.pointer,operation.pathItem).visible)
                    if(parameter.location==='body'&&parameter.definition)
                        add(parameter.definition,source,swaggerMedia(context,source.resource,source.pointer,'consumes'));
                for(const name of graph.docs.get(source.resource)!.dataNode(source.pointer+'/responses')?.children.keys()??[]){
                    if(name.startsWith('x-'))continue;
                    let at={resource:source.resource,pointer:source.pointer+'/responses/'+escape(name)};
                    const seen=new Set<string>();
                    for(let depth=0;depth<128;depth++){
                        inspect();
                        if(seen.has(identity(at)))break;
                        seen.add(identity(at));
                        const reference=context.referenceAs(at.resource,at.pointer,'$ref','response');
                        if(!reference){add(at,source,swaggerMedia(context,source.resource,source.pointer,'produces'));break;}
                        if(reference.resolution!=='resolved')break;
                        at={resource:reference.targetResource!,pointer:reference.targetPointer!};
                    }
                }
            }
        }
    }
    async prepare(scopes:Iterable<GraphScope>=migrationScopes(this.contexts)):Promise<void>{
        const uses:BinaryUse[]=[];
        // Conversion visits every captured entry. Private consumers of a
        // secondary API need certificates even when the primary entry reaches
        // only one unrelated schema in that same physical document.
        for(const scope of scopes)if(scope.kind==='schema')uses.push(...this.inspect(scope).filter(rawBinaryUse));
        await this.constraints.prepare(uses);
    }
    rawCompatible(use:Use,family:string):boolean {
        const seen=new Set<string>();
        const visit=(scope:GraphScope,path:readonly Step[]):boolean=>{
            const key=JSON.stringify([scope.resource,scope.pointer,path]);
            if(seen.has(key))return true;
            if(seen.size>=2048)throw new SourceError('limit.migration.binary','Raw-schema assertion inspection exceeds 2048 occurrences');
            seen.add(key);
            const value=this.graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            if(value===true)return true;
            if(value===false)return true;
            if(value===null||typeof value!=='object'||Array.isArray(value))return false;
            const child=(pointer:string,steps=path)=>{
                const at=this.graph.scopeAs(scope.resource,pointer,'schema');
                return at!==undefined&&visit(at,steps);
            };
            for(const keyword of modernFamily(scope.family)?['$ref','$dynamicRef']:['$ref'])if(typeof value[keyword]==='string'){
                const edge=this.graph.referenceAs(scope.resource,scope.pointer,keyword,'schema');
                const projection=edge&&projectSchemaReference(edge);
                const target=projection?.state==='fixed'&&this.graph.scopeAs(projection.target.resource,projection.target.pointer,'schema');
                if(!target||!visit(target,path))return false;
                if(!modernFamily(scope.family))return true;
            }
            if(path.length){
                // Container enums compare literal JSON data, whose embedded
                // octet strings are not modern raw leaves. They need a separate
                // whole-instance mapping rather than a leaf annotation edit.
                if(!rawContainerLiteralUnchanged(value,path)&&!this.constraints.compatible(use,scope,path))return false;
            }else{
                if(!modernFamily(scope.family)&&rawConstraintBlocker(value)!==undefined&&!this.constraints.compatible(use,scope,path))return false;
            }
            for(const keyword of ['allOf','anyOf','oneOf'])if(Array.isArray(value[keyword]))
                for(let index=0;index<value[keyword].length;index++)if(!child(scope.pointer+'/'+keyword+'/'+index))return false;
            for(const name of ['not',...(modernFamily(scope.family)?['if','then','else']:[])])
                if(Object.hasOwn(value,name)&&!child(scope.pointer+'/'+name))return false;
            if(path.length){
                const [step,...rest]=path;
                if(typeof step==='object'&&Object.hasOwn(value.properties??{},step.property))
                    return child(scope.pointer+'/properties/'+escape(step.property),rest);
                if(step==='item'&&Object.hasOwn(value,'items'))return child(scope.pointer+'/items',rest);
                if(step==='nested')return false;
            }
            return true;
        };
        return visit(use.schema,use.path);
    }
    inspect(scope:GraphScope):readonly Use[]{
        const pending:Visit[]=[{scope,path:[]}],seen=new Set<string>(),uses:Use[]=[];
        while(pending.length){
            const current=pending.pop()!,at=current.scope,{resource,pointer}=at,path=current.path;
            const key=JSON.stringify([resource,pointer,path]);
            if(seen.has(key))continue;
            if(seen.size>=2048)throw new SourceError('limit.migration.binary','Binary representation inspection exceeds 2048 captured occurrences');
            seen.add(key);
            for(const incoming of this.incoming.get(identity(at))??[])pending.push({scope:incoming,path});
            const tokens=segments(pointer),last=tokens.at(-1),parent=pointer.slice(0,pointer.lastIndexOf('/'));
            const owner=this.graph.scopes.get(resource+'#'+parent);
            if(last==='schema'&&owner?.family==='2.0'&&['response','parameter'].includes(owner.kind)){
                for(const use of this.swaggerUses.get(identity(owner))??[])
                    uses.push({...use,kind:path.length?'data':'body',representation:path.length?undefined:this.bodyRepresentation(at,use.mediaType),schema:at,path});
                continue;
            }
            const mediaUses=this.mediaUses.get(identity(at));
            if(mediaUses){
              for(const {context,occurrence,forms,transfers}of mediaUses){
                const mediaType=occurrence.mediaType,source=occurrence.use;
                const essence=mediaType.split(';')[0].trim().toLowerCase();
                const part=path[0];
                if(essence.startsWith('multipart/')||essence==='application/x-www-form-urlencoded'){
                    if(part&&typeof part==='object'&&path.slice(1).every(step=>step==='item')){
                        const value=context.docs.get(occurrence.definition.resource)!.dataNode(occurrence.definition.pointer)!.value;
                        let shape=forms.shape(at.resource,at.pointer).properties?.[part.property];
                        if(shape?.types?.includes('array')){
                            // Named MIME encoding applies to each array item.
                            // The array container is modeled data, not a raw
                            // part instance, even when all of its items are raw.
                            if(path.length===1){uses.push({kind:'data',source,schema:at,path});continue;}
                            shape=shape.items;
                        }
                        const rule=occurrence.encoding.mode==='named'?value.encoding?.[part.property]:undefined;
                        // Styled encodings use their RFC6570 text representation.
                        const styled=essence==='application/x-www-form-urlencoded'&&
                            ['style','explode','allowReserved'].some(name=>Object.hasOwn(rule??{},name));
                        const contentType=styled?'text/plain':rule?.contentType??shape?.defaultContentType??formContentType({},at.family);
                        let representation:'data'|'unknown'|undefined=essence==='application/x-www-form-urlencoded'?'data':undefined;
                        if(representation===undefined){
                            const steps:MultipartSchemaStep[]=path.map(step=>step==='item'?{item:undefined}:{property:(step as {property:string}).property});
                            try{
                                const transfer=transfers.schemaPathEncoding(at,steps);
                                if(transfer.schemaEncoded)representation='data';
                                else if(transfer.instanceEncoding==='octets'&&!mediaTypes(contentType).every(type=>
                                    runtimeMediaKind(type.text)==='opaque'&&runtimeBinaryMedia(type.text)))
                                    // A legacy binary annotation can force an
                                    // octet view even for a JSON/text MIME part.
                                    // The target codec binding is not established
                                    // by a JSON-compatible media label alone.
                                    representation='unknown';
                            }
                            catch(error){
                                if(!(error instanceof SourceError)||error.code.startsWith('limit.'))throw error;
                                representation='unknown';
                            }
                        }
                        uses.push({kind:'part',representation,mediaType:contentType,source,schema:at,path});
                    }else uses.push({kind:'data',source,schema:at,path});
                }else uses.push({kind:path.length?'data':'body',representation:path.length?undefined:this.bodyRepresentation(at,mediaType,context),mediaType,source,schema:at,path});
              }
                continue;
            }
            if(last==='schema'&&owner&&['parameter','header'].includes(owner.kind)){
                uses.push({kind:'data',source:owner,schema:at,path});continue;
            }
            let ancestor:GraphScope|undefined,next=path;
            const container=tokens.at(-2);
            if(container==='properties'){
                const above=parent.slice(0,parent.lastIndexOf('/'));
                ancestor=this.graph.scopeAs(resource,above,'schema');
                next=[{property:last!},...path];
            }else if(['allOf','anyOf','oneOf'].includes(container??''))
                ancestor=this.graph.scopeAs(resource,parent.slice(0,parent.lastIndexOf('/')),'schema');
            else if(['items','additionalProperties','not',...(modernFamily(at.family)?['if','then','else']:[])].includes(last??'')){
                ancestor=this.graph.scopeAs(resource,parent,'schema');
                if(last==='items')next=['item',...path];
                else if(last==='additionalProperties')next=['nested',...path];
            }
            if(ancestor){
                // Once more than one nested property is crossed, the value is
                // ordinary data rather than the MIME part itself. Collapse only
                // that classification state; recursive references remain bounded.
                next=binaryApplicationPath(next);
                pending.push({scope:ancestor,path:next});
            }
        }
        return uses;
    }
    private bodyRepresentation(schema:GraphScope,mediaType:string|undefined,context=this.graph):'data'|'unknown'|undefined {
        try{
            if(mediaType===undefined)return 'unknown';
            if(runtimeMediaKind(mediaType)!=='opaque')return;
            return wholeBodyEncoding(context,schema)!==undefined?'data':undefined;
        }
        catch(error){
            if(!(error instanceof SourceError)||error.code.startsWith('limit.'))throw error;
            return 'unknown';
        }
    }
}

export function binaryUseRepresentation(use:Use):'raw'|'data'|'unknown' {
    if(use.representation!==undefined)return use.representation;
    if(use.kind==='data')return 'data';
    if(use.mediaType===undefined)return 'unknown';
    const kinds=mediaTypes(use.mediaType).map(type=>{
        if(type.type==='*'||type.subtype==='*')return 'unknown';
        return runtimeMediaKind(type.text)!=='opaque'?'data':runtimeBinaryMedia(type.text)?'raw':'unknown';
    });
    return kinds.every(kind=>kind==='raw')?'raw':kinds.every(kind=>kind==='data')?'data':'unknown';
}
export const rawBinaryUse=(use:Use)=>binaryUseRepresentation(use)==='raw';

/** Original occurrence evidence survives independently of source projection.
 * Guard and literal emission remains a separate caller responsibility. */
export type MigrationBinaryRepresentation=Readonly<{
    context:ReferenceGraph;scope:GraphScope;
    uses:readonly BinaryUse[];rawUses:readonly BinaryUse[];
    hasData:boolean;hasUnknown:boolean;hasRawBody:boolean;
    rawCompatible:boolean|undefined;scalarEquivalent:string|undefined;
    originalRaw:boolean;
}>;
export function migrationBinaryRepresentation(analysis:BinaryUses,context:ReferenceGraph,scope:GraphScope,
    to:string,selectedUses?:readonly BinaryUse[]):MigrationBinaryRepresentation {
    const captured=context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value,from=scope.family;
    const value=captured!==null&&typeof captured==='object'&&!Array.isArray(captured)?captured:undefined;
    const uses=from==='2.0'&&to==='3.0'&&value?.type!=='file'?[]:selectedUses===undefined?analysis.inspect(scope):[...selectedUses];
    const rawUses:BinaryUse[]=[];
    let hasData=false,hasUnknown=false,hasRawBody=false;
    for(const use of uses){
        const representation=binaryUseRepresentation(use);
        if(representation==='raw'){rawUses.push(use);if(use.kind==='body')hasRawBody=true;}
        else if(representation==='data')hasData=true;
        else hasUnknown=true;
    }
    const allRaw=rawUses.length>0&&rawUses.length===uses.length;
    let rawCompatible:boolean|undefined,scalarEquivalent:string|undefined;
    if(value&&from==='2.0'&&to==='3.0'&&value.type==='file')
        rawCompatible=uses.length>0&&uses.every(use=>rawBinaryUse(use)&&analysis.rawCompatible(use,from));
    else if(value&&(from==='2.0'||from==='3.0')&&modernFamily(to)&&
        !(from==='2.0'&&value.type==='file')&&value.format!=='byte'&&rawUses.length&&
        (['type','minLength','pattern','enum','const'].some(name=>Object.hasOwn(value,name))||value.format==='binary')){
        scalarEquivalent=analysis.constraints.scalar(scope,selectedUses);
        if(!(rawConstraintBlocker(value)&&scalarEquivalent===undefined)&&allRaw)
            rawCompatible=uses.every(use=>analysis.rawCompatible(use,from));
    }else if(value&&modernFamily(from)&&(to==='3.0'||to==='2.0')&&allRaw&&
        (rawUses.some(use=>use.kind==='part')||['type','format','minLength','pattern','enum','const','contentMediaType','contentEncoding'].some(name=>Object.hasOwn(value,name))))
        rawCompatible=rawUses.every(use=>analysis.rawCompatible(use,from));
    return Object.freeze({context,scope,uses:Object.freeze(uses),rawUses:Object.freeze(rawUses),
        hasData,hasUnknown,hasRawBody,rawCompatible,scalarEquivalent,originalRaw:modernFamily(from)&&allRaw});
}

type BinaryPlan=Readonly<{
    fields:ReadonlyMap<string,unknown>;omitted:ReadonlySet<string>;assertions:readonly string[];
    history:readonly SourceLocation[];representation:MigrationBinaryRepresentation;projection?:RawConstraintProjection;
    formatConjunct?:SourceLocation;inactiveContent?:GraphScope;
}>;

/** Original binary applicability and inverse assertions are selected once.
 * The temporary writer and final occurrence output share this exact policy;
 * neither a target spelling nor a prepared physical owner proves a raw use. */
function binaryUpgradePlan(analysis:BinaryUses,context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    selectedUses?:readonly BinaryUse[]):BinaryPlan|undefined {
    const document=context.docs.get(scope.resource)!,value=document.dataNode(scope.pointer)?.value,from=scope.family;
    if(!value||typeof value!=='object'||Array.isArray(value)||context.referenceObject(value,scope)||
        !(from==='2.0'&&target==='3.0'||(from==='2.0'||from==='3.0')&&modernFamily(target)))return;
    // The original file domain must satisfy the existing raw-instance inverse;
    // merely counting raw uses does not prove containing literal constraints.
    const representation=migrationBinaryRepresentation(analysis,context,scope,
        from==='2.0'&&value.type==='file'&&modernFamily(target)?'3.0':target,selectedUses);
    const fields=new Map<string,unknown>(),omitted=new Set<string>(),history:SourceLocation[]=[],assertions:string[]=[];
    const at=(name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
    const retain=(name:string)=>history.push(at(name));
    const fail=(name:string,message:string,reason:'unavailable-proof'|'target-representation'='unavailable-proof')=>
        issue(at(name),'migration.schema.binary-context',message,reason);
    const result=(projection?:RawConstraintProjection):BinaryPlan=>Object.freeze({fields,omitted,
        history:Object.freeze(history),assertions:Object.freeze(assertions),representation,...(projection?{projection}:{})});
    if(from==='2.0'&&target==='3.0'){
        if(value.type==='file'){
            if(!representation.rawCompatible){
                fail('type','Swagger file bypasses data decoding; every occurrence needs captured raw-media evidence to preserve arbitrary entity bytes',
                    representation.hasData?'target-representation':'unavailable-proof');return;
            }
            if(Object.hasOwn(value,'format'))retain('format');
        }
        return result();
    }
    const uses=representation.uses,raw=representation.rawUses;
    if(from==='2.0'&&value.type==='file'){
        if(!representation.rawCompatible){
            fail('type','Swagger file bypasses data decoding; every target occurrence needs a captured raw-media binding to preserve arbitrary entity bytes',
                representation.hasData?'target-representation':'unavailable-proof');return;
        }
        if(Object.hasOwn(value,'format'))retain('format');
        omitted.add('type');omitted.add('format');return result();
    }
    if(value.format==='byte'){
        if(representation.hasUnknown||representation.hasRawBody){
            fail('format','A whole encoded binary body needs its media-aware encoded-string interpretation before conversion');return;
        }
        omitted.add('format');fields.set('contentEncoding','base64');return result();
    }
    const sensitive=['type','minLength','pattern','enum','const'].some(name=>Object.hasOwn(value,name))||value.format==='binary';
    if(!sensitive)return result();
    if(!raw.length){
        if(value.format==='binary'&&(!uses.length||representation.hasUnknown))
            fail('format','The binary schema needs a captured concrete raw or modeled-data media binding');
        return result();
    }
    const blocker=rawConstraintBlocker(value),equivalent=representation.scalarEquivalent;
    if(blocker&&equivalent===undefined){
        issue(at(blocker),'migration.schema.binary-constraint',
            blocker==='pattern'?'No length-language or redundant-constraint certificate establishes this octet-string pattern; the target has no direct raw-byte pattern assertion':
                'Nonempty octet literals have no JSON literal spelling for equality with modern raw instances',rawConstraintReason(value,blocker));return;
    }
    if(raw.length!==uses.length){fail('format','This raw/data occurrence still needs independent schema ownership for its applicable assertions');return;}
    if(!representation.rawCompatible){fail('format','A containing literal assertion or referenced constraint lacks a complete raw-instance mapping');return;}
    const projection=rawConstraintProjection(document,scope.pointer,equivalent);
    for(const name of projection.omitted)omitted.add(name);
    for(const name of projection.retained){omitted.add(name);retain(name);}
    assertions.push(...projection.assertions);return result(projection);
}

/** Reverse effects describe the original raw or encoded-string program. In
 * particular, raw bytes do not acquire a JSON string type merely to run a
 * file proof, and active decoded-schema bindings retain their own authority. */
function binaryReversePlan(analysis:BinaryUses,context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    selectedUses?:readonly BinaryUse[]):BinaryPlan|undefined {
    const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(!modernFamily(scope.family)||target!=='2.0'&&target!=='3.0'||!value||typeof value!=='object'||Array.isArray(value))return;
    const representation=migrationBinaryRepresentation(analysis,context,scope,target,selectedUses),uses=representation.uses,raw=representation.rawUses;
    const fields=new Map<string,unknown>(),omitted=new Set<string>(),history:SourceLocation[]=[];
    let inactiveContent:GraphScope|undefined,formatConjunct:SourceLocation|undefined;
    const at=(name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
    const retire=(name:string)=>{omitted.add(name);history.push(at(name));};
    const fail=(name:string,message:string,reason:'unavailable-proof'|'target-representation'='unavailable-proof')=>
        issue(at(name),'migration.schema.binary-context',message,reason);
    const result=():BinaryPlan=>Object.freeze({fields,omitted,assertions:Object.freeze([]),history:Object.freeze(history),representation,
        ...(formatConjunct?{formatConjunct}:{}),...(inactiveContent?{inactiveContent}:{})});
    const sensitive=raw.some(use=>use.kind==='part')||['type','format','minLength','pattern','enum','const','contentMediaType','contentEncoding'].some(name=>Object.hasOwn(value,name));
    if(raw.length&&sensitive){
        if(raw.length!==uses.length){fail('type','Modern raw and JSON consumers still need independent schema owners before lowering');return;}
        if(!representation.rawCompatible){fail('type','Containing literal equality needs a complete raw/data projection before lowering');return;}
        if(Object.hasOwn(value,'contentEncoding'))retire('contentEncoding');
        if(Object.hasOwn(value,'contentSchema')){
            omitted.add('contentSchema');inactiveContent=context.scopeAs(scope.resource,scope.pointer+'/contentSchema','schema');
        }
        if(Object.hasOwn(value,'format')&&value.format!=='binary')retire('format');
        for(const name of ['minLength','pattern'])if(Object.hasOwn(value,name))retire(name);
        const rejecting=['type','enum','const'].some(name=>Object.hasOwn(value,name));
        if(rejecting)fields.set('type','number');
        if(Object.hasOwn(value,'contentMediaType')||raw.some(use=>use.kind==='part')){
            if(target==='3.0'&&!rejecting){fields.set('type','string');fields.set('format','binary');}
            omitted.add('contentMediaType');
        }
        return result();
    }
    if(raw.length)return result();
    if(['contentEncoding','contentMediaType','contentSchema'].some(name=>Object.hasOwn(value,name))&&
        !new MigrationSchemaProofs(context).domains(scope).has('string'))return result();
    if(Object.hasOwn(value,'contentSchema')&&Object.hasOwn(value,'contentMediaType'))return result();
    const encoded=value.contentEncoding==='base64';
    if(Object.hasOwn(value,'contentEncoding')&&!encoded||!encoded&&!Object.hasOwn(value,'contentMediaType'))return result();
    if(encoded){
        if(value.format==='binary'){
            fail('format','The legacy binary format would activate an octet transfer alongside base64; no single faithful encoding binds both annotations','target-representation');return;
        }
        if(typeof value.format==='string'&&value.format!=='byte')formatConjunct=at('format');
        if(representation.hasUnknown||representation.hasRawBody){
            fail('contentEncoding','A whole encoded binary body needs its captured string/media representation before lowering');return;
        }
        omitted.add('contentEncoding');fields.set('format','byte');
    }
    if(Object.hasOwn(value,'contentMediaType')){
        if(!uses.length||uses.some(use=>use.kind==='data'||use.mediaType===undefined)){
            fail('contentMediaType','The decoded content media type has no proved concrete media binding at every occurrence');return;
        }
        omitted.add('contentMediaType');
    }
    return result();
}

export type MigrationBinaryOutput=Readonly<{
    program:string;
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];history:readonly SourceLocation[];
    representation:MigrationBinaryRepresentation;preserved:readonly GraphScope[];
    unapplied:readonly Readonly<{scope:GraphScope;proof:Readonly<{kind:'raw-non-string-content';representation:MigrationBinaryRepresentation;applicationPath?:readonly BinaryStep[]}>}>[];
    replacement?:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'binary-representation';fields:readonly string[];result:BinaryPlan;
            constraints:ReturnType<BinaryConstraintProofs['output']>;uses:readonly BinaryUse[]|undefined;applicationPath?:readonly BinaryStep[]}>}>;
}>;

/** Actual media selection carries every prepared raw path through containing
 * literal projection, even when the containing object's own representation is
 * data. Independent data copies select their own original sources explicitly.
 * No generated assertion is parsed or assigned an intermediate coordinate. */
export function compileMigrationBinaryOutput(analysis:BinaryUses,context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    selectedUses?:readonly BinaryUse[],applicationPath?:readonly BinaryStep[]):MigrationBinaryOutput|undefined {
    const original=context.docs.get(scope.resource)!.dataNode(scope.pointer)!,value=original.value,from=scope.family;
    if(!value||typeof value!=='object'||Array.isArray(value)||context.referenceObject(value,scope)||
        !(from==='2.0'&&target==='3.0'||(from==='2.0'||from==='3.0')&&modernFamily(target)||modernFamily(from)&&(target==='2.0'||target==='3.0')))return;
    const sources=selectedUses===undefined?undefined:new Set(selectedUses.map(use=>use.source));
    const prefix=applicationPath===undefined?undefined:binaryApplicationPath(applicationPath);
    // Select the original application's contributing cases, not a reduced
    // Case.paths proof. Containing literals keep their joint raw-path evidence.
    const prepared=sources===undefined?undefined:analysis.constraints.usesFor(scope).filter(use=>sources.has(use.source)&&
        (prefix===undefined||rawApplicationPrefix(use.path,prefix)));
    const constraints=analysis.constraints.output(scope,from,target,issue,prepared);
    const plan=(modernFamily(from)?binaryReversePlan:binaryUpgradePlan)(analysis,context,scope,target,issue,selectedUses);if(!plan)return;
    const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set([...constraints.omitted,...plan.omitted]);
    for(const [name,raw]of constraints.fields)fields.set(name,migrationValueOccurrence(new RawJsonValue(raw)));
    for(const [name,value]of plan.fields)fields.set(name,migrationValueOccurrence(value));
    for(const name of fields.keys())omitted.delete(name);
    const history=new Map<string,SourceLocation>(plan.history.map(location=>[JSON.stringify([location.resource,location.pointer]),location]));
    for(const name of constraints.retained){const location={resource:scope.resource,pointer:scope.pointer+'/'+escape(name)};history.set(JSON.stringify([location.resource,location.pointer]),location);}
    const assertions=[...new Set([...constraints.conjunctions,...plan.assertions])];
    const conjunctions:MigrationOutputOccurrence[]=assertions.map(raw=>migrationValueOccurrence(new RawJsonValue(raw)));
    if(plan.formatConjunct)conjunctions.push(Object.freeze({kind:'mapping',fields:new Map([['format',
        capturedMigrationOccurrence(context.docs.get(scope.resource)!,plan.formatConjunct.pointer,{context,scope})]])}));
    // Equal effects on the same original contextual Scope are one program.
    // Proof uses remain on the result; only this identity canonicalizes order.
    const program=JSON.stringify({
        fields:[...fields].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([name,field])=>{
            const value=(field as Extract<MigrationOutputOccurrence,{kind:'value'}>).value;
            return [name,value instanceof RawJsonValue?['raw',value.text]:['value',value]];
        }),
        omitted:[...omitted].sort(),assertions:[...assertions].sort(),
        history:[...history.values()].map(at=>JSON.stringify([at.resource,at.pointer])).sort(),
        formatConjunct:plan.formatConjunct?value.format:null,
        preserved:plan.inactiveContent?[plan.inactiveContent.resource,plan.inactiveContent.pointer]:null,
    });
    const changed=fields.size||omitted.size||conjunctions.length||history.size;
    return Object.freeze({program,fields,omitted,conjunctions:Object.freeze(conjunctions),representation:plan.representation,
        preserved:Object.freeze(plan.inactiveContent?[plan.inactiveContent]:[]),
        unapplied:Object.freeze(plan.inactiveContent?[Object.freeze({scope:plan.inactiveContent,
            proof:Object.freeze({kind:'raw-non-string-content' as const,representation:plan.representation,...(prefix===undefined?{}:{applicationPath:prefix})})})]:[]),
        history:Object.freeze([...history.values()]),...(changed?{replacement:Object.freeze({context,application:scope,scope,
            proof:Object.freeze({kind:'binary-representation' as const,fields:Object.freeze([...new Set([
                ...fields.keys(),...omitted,...[...history.values()].map(location=>segments(location.pointer).at(-1)!)
            ])].filter(name=>original.children.has(name))),
                result:plan,constraints,uses:prepared===undefined?undefined:Object.freeze(prepared),...(prefix===undefined?{}:{applicationPath:prefix})})})}:{})});
}

/** Propagate already-proved local effects over original Schema dependencies.
 * SCCs give recursive applications one child-first recipe. Only components
 * touched by an actual recipe and their ancestors receive selection keys. */
export function compileMigrationBinaryProgramKeys(dependencies:ReadonlyMap<string,ReadonlySet<string>>,
    effects:readonly ReadonlyMap<string,string>[],stateIdentity:(state:string)=>string=state=>state):readonly ReadonlyMap<string,string>[] {
    let work=0,states=0;
    const inspect=()=>{if(++work>2000000)throw new SourceError('limit.migration.binary-program','Binary program propagation exceeds 2000000 dependency states');};
    const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;
    type Selection={effects:readonly (readonly [string,string])[];keys?:ReadonlyMap<string,string>};
    const selections=new Map<string,Selection>(),requests:Selection[]=[];
    for(const input of effects){
        inspect();const entries=[...input];for(const _ of entries)inspect();entries.sort(([a],[b])=>compare(a,b));
        const recipe=JSON.stringify(entries);let selection=selections.get(recipe);
        if(!selection){selection={effects:entries};selections.set(recipe,selection);}requests.push(selection);
    }
    const seeds=new Set<string>();
    for(const selection of selections.values())for(const [state]of selection.effects){
        inspect();seeds.add(state);if(seeds.size>400000)throw new SourceError('limit.migration.binary-program','Binary program propagation exceeds 400000 original Schema states');
    }
    const empty:ReadonlyMap<string,string>=new Map();
    if(!seeds.size)return Object.freeze(effects.map(()=>empty));
    const parents=new Map<string,Set<string>>(),nodes=new Set<string>(seeds);
    const admit=(state:string)=>{nodes.add(state);if(nodes.size>400000)throw new SourceError('limit.migration.binary-program','Binary program propagation exceeds 400000 original Schema states');};
    for(const [state,children]of dependencies){
        inspect();admit(state);
        for(const child of children){inspect();admit(child);let incoming=parents.get(child);if(!incoming){incoming=new Set();parents.set(child,incoming);}incoming.add(state);}
    }
    // No other original Schema can depend on any selected effect.
    const touched=new Set(seeds),pending=[...seeds];
    for(let index=0;index<pending.length;index++){
        inspect();for(const parent of parents.get(pending[index])??[]){inspect();if(!touched.has(parent)){touched.add(parent);pending.push(parent);}}
    }
    const visited=new Set<string>(),order:string[]=[],none:ReadonlySet<string>=new Set();
    for(const state of touched){
        inspect();if(visited.has(state))continue;
        const stack:{state:string;children:Iterator<string>}[]=[{state,children:(dependencies.get(state)??none).values()}];visited.add(state);
        while(stack.length){
            inspect();const top=stack.at(-1)!,child=top.children.next();
            if(child.done){order.push(top.state);stack.pop();}
            else if(touched.has(child.value)&&!visited.has(child.value)){
                visited.add(child.value);stack.push({state:child.value,children:(dependencies.get(child.value)??none).values()});
            }
        }
    }
    const componentOf=new Map<string,number>(),components:string[][]=[];
    for(let index=order.length-1;index>=0;index--){
        inspect();const state=order[index];if(componentOf.has(state))continue;
        const component=components.length,members:string[]=[],stack=[state];componentOf.set(state,component);
        while(stack.length){
            inspect();const member=stack.pop()!;members.push(member);
            for(const parent of parents.get(member)??[]){inspect();if(touched.has(parent)&&!componentOf.has(parent)){componentOf.set(parent,component);stack.push(parent);}}
        }
        members.sort(compare);components.push(members);
    }
    // Actual graph nodes retain application paths for traversal. A recipe
    // names original scopes, so equal effects under two paths share output.
    const componentIdentities=components.map(members=>JSON.stringify([...new Set(members.map(stateIdentity))].sort(compare)));
    const children=new Map<number,Set<number>>(),ancestors=new Map<number,Set<number>>();
    for(const state of touched){
        inspect();const parent=componentOf.get(state)!;
        for(const target of dependencies.get(state)??[]){
            inspect();const child=componentOf.get(target);if(child===undefined||parent===child)continue;
            let outgoing=children.get(parent);if(!outgoing){outgoing=new Set();children.set(parent,outgoing);}outgoing.add(child);
            let incoming=ancestors.get(child);if(!incoming){incoming=new Set();ancestors.set(child,incoming);}incoming.add(parent);
        }
    }
    const canonical=(entries:readonly (readonly [string,string])[])=>[...new Map(entries.map(entry=>[JSON.stringify(entry),entry])).values()]
        .sort(([a,x],[b,y])=>compare(a,b)||compare(x,y));
    const programs=new Map<string,Set<string>>();
    for(const selection of selections.values()){
        if(!selection.effects.length){selection.keys=empty;continue;}
        const direct=new Map<number,(readonly [string,string])[]>();
        for(const entry of selection.effects){inspect();const component=componentOf.get(entry[0])!,values=direct.get(component)??[];values.push(entry);direct.set(component,values);}
        const affected=new Set(direct.keys()),closure=[...affected];
        for(let index=0;index<closure.length;index++){
            inspect();for(const parent of ancestors.get(closure[index])??[]){inspect();if(!affected.has(parent)){affected.add(parent);closure.push(parent);}}
        }
        const remaining=new Map<number,number>(),ready:number[]=[],keys=new Map<number,string>(),result=new Map<string,string>();
        for(const component of affected){
            inspect();let count=0;for(const child of children.get(component)??[]){inspect();if(affected.has(child))count++;}
            remaining.set(component,count);if(!count)ready.push(component);
        }
        while(ready.length){
            inspect();const component=ready.pop()!,descendants:(readonly [string,string])[]=[];
            for(const child of children.get(component)??[]){inspect();const key=keys.get(child);if(key!==undefined)descendants.push([componentIdentities[child],key]);}
            const local=canonical((direct.get(component)??[]).map(([state,recipe])=>[stateIdentity(state),recipe] as const));
            const program=createHash('sha256').update(JSON.stringify([componentIdentities[component],local,canonical(descendants)])).digest('hex');keys.set(component,program);
            for(const state of components[component]){
                inspect();const original=stateIdentity(state);let known=programs.get(original);if(!known){known=new Set();programs.set(original,known);}
                if(!known.has(program)){known.add(program);if(++states>400000)throw new SourceError('limit.migration.binary-program','Binary program propagation exceeds 400000 final Schema states');}
                result.set(state,program);
            }
            for(const parent of ancestors.get(component)??[]){
                inspect();if(!affected.has(parent))continue;const count=remaining.get(parent)!-1;remaining.set(parent,count);if(!count)ready.push(parent);
            }
        }
        selection.keys=result;
    }
    return Object.freeze(requests.map(selection=>selection.keys!));
}

/** Temporary restricted-family adapter. Forward conversion consumes the
 * original output above directly; only modern-to-older writes remain here. */
export async function migrateBinarySchemas(graph:ReferenceGraph,sources:Map<string,SourcePlan>,from:string,to:string,issue:MigrationIssue,owners:MigrationSchemaOwners,contexts:readonly ReferenceGraph[]):Promise<ReadonlySet<string>> {
    const rawScopes=new Set<string>();
    if(!modernFamily(from)||(to!=='3.0'&&to!=='2.0'))return rawScopes;
    const uses=new BinaryUses(graph,contexts);
    await uses.prepare();
    uses.constraints.project(sources,owners,from,to,issue);
    for(const {graph:context,scope}of migrationScopeUses(contexts)){
        if(scope.kind!=='schema')continue;
        if(scope.family!==from)continue;
        const doc=context.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
        if(value===null||typeof value!=='object'||Array.isArray(value)||!modernFamily(from)&&typeof value.$ref==='string')continue;
        const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);
        if(pointer===undefined)continue;
        const plan=binaryReversePlan(uses,context,scope,to,issue);if(!plan)continue;
        if(plan.representation.originalRaw)rawScopes.add(JSON.stringify([scope.resource,scope.pointer]));
        const collection=()=>{
            const at=pointer+'/allOf';if(!source.doc.dataNode(at))source.set(at,[]);return at;
        };
        if(plan.formatConjunct){
            const at=collection(),branch=at+'/'+source.doc.dataNode(at)!.children.size;
            source.set(branch,{});source.move(pointer+plan.formatConjunct.pointer.slice(scope.pointer.length),branch+'/format');
        }
        for(const location of plan.history)owners.retainLiteralValue(location,source,pointer+location.pointer.slice(scope.pointer.length),'binary_constraint');
        if(plan.inactiveContent)owners.move(plan.inactiveContent,source,pointer+'/contentSchema','raw_inactive_content',{context,layout:'array-item'});
        for(const name of plan.omitted)source.remove(pointer+'/'+escape(name));
        for(const [name,value]of plan.fields)source.set(pointer+'/'+escape(name),value);
        for(const assertion of plan.assertions){const at=collection();source.exact(at+'/'+source.doc.dataNode(at)!.children.size,assertion);}
    }
    return rawScopes;
}
