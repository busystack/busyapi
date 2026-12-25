import {createHash} from 'node:crypto';
import {componentNamePolicy,permitsMemberName} from './member_names';
import {documentUriBase,resolveUri,type ReferenceGraph,type GraphScope} from './reference_graph';
import {escape,SourceError} from './document';
import type {SourceLocation} from './source_plan';
import {documentUriValidity} from './document_uris';
import {migrationPrimitiveSchema,type MigrationIssue,type MigrationPrimitiveSchema} from './migration_schema';
import {ParameterSemantics,type ParameterOccurrence} from './parameter_semantics';
import {swaggerMedia,swaggerServers} from './swagger_operation';
import {planSwaggerMedia,type MigrationSwaggerMedia,type MigrationSwaggerMediaUse} from './migration_swagger_media';
import {modernFamily} from './specification';
import {migrationOperationUses} from './migration_operation_contexts';
import type {MigrationFieldPlan} from './migration_emission';
import type {MigrationTermsOutput} from './migration_terms';

const schemaFields=['type','format','items','default','maximum','exclusiveMaximum','minimum','exclusiveMinimum','maxLength','minLength','pattern','maxItems','minItems','uniqueItems','enum','multipleOf'];
type Serialization=Readonly<{style:string;explode:boolean}>;
export type MigrationSwaggerFlat=Readonly<{
    context:ReferenceGraph;scope:GraphScope;fields:readonly SourceLocation[];
    primitive:readonly MigrationPrimitiveSchema[];serialization?:Serialization;
}>;
export type MigrationSwaggerFormMember=Readonly<{
    parameter:Readonly<ParameterOccurrence>;fields:readonly SourceLocation[];
    primitive:readonly MigrationPrimitiveSchema[];overrides:readonly MigrationFieldPlan[];
    retained:readonly SourceLocation[];required:boolean;
    encoding?:Readonly<{contentType?:string;style?:string;explode?:boolean}>;
}>;
export type MigrationSwaggerFormContent=Readonly<{mediaType:string;members:readonly MigrationSwaggerFormMember[]}>;
export type MigrationSwaggerOperation=MigrationSwaggerMediaUse&Readonly<{
    forms:readonly Readonly<ParameterOccurrence>[];formContent:readonly MigrationSwaggerFormContent[];
    servers?:readonly Readonly<{url:string}>[];
}>;
export type MigrationSwaggerUpgradePlan=Readonly<{
    contexts:readonly ReferenceGraph[];
    models:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;name:string}>[];
    flat:readonly MigrationSwaggerFlat[];operations:readonly MigrationSwaggerOperation[];
    roots:readonly Readonly<{context:ReferenceGraph;root:GraphScope;servers:readonly Readonly<{url:string}>[]}>[];
    security:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;type:string;flow?:string;fieldSources:readonly SourceLocation[]}>[];
    parameterArrays:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;members:readonly Readonly<ParameterOccurrence>[]}>[];
    parameterMaps:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;members:readonly Readonly<{name:string;parameter:Readonly<ParameterOccurrence>}>[]}>[];
    media:MigrationSwaggerMedia;
    terms:readonly MigrationTermsOutput[];
}>;
const at=(scope:SourceLocation,name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
const capturedParameter=(parameter:ParameterOccurrence):Readonly<ParameterOccurrence>=>Object.freeze({...parameter,
    source:Object.freeze({...parameter.source}),...(parameter.definition?{definition:Object.freeze({...parameter.definition})}:{})});

/** Capture native topology and qualified fields without creating any modern
 * source tree. Final schema/property/body/member placement belongs to the
 * common occurrence compiler, including every inherited operation use. */
export function planSwaggerUpgrade(graph:ReferenceGraph,issue:MigrationIssue,contexts:readonly ReferenceGraph[],targetFamily:string):MigrationSwaggerUpgradePlan {
    const scopes=contexts.flatMap(graph=>[...graph.entryScopes()].filter(scope=>scope.family==='2.0').map(scope=>({graph,scope})))
        .sort((a,b)=>a.scope.resource.localeCompare(b.scope.resource)||a.scope.pointer.localeCompare(b.scope.pointer));
    if(scopes.length>200000)throw new SourceError('limit.migration.uses','Conversion ownership exceeds 200000 captured scope states');
    const fields=(context:ReferenceGraph,scope:SourceLocation,names:readonly string[])=>Object.freeze(names
        .filter(name=>context.docs.get(scope.resource)!.dataNode(at(scope,name).pointer)).map(name=>at(scope,name)));
    const primitives=(context:ReferenceGraph,scope:GraphScope)=>{
        const result:MigrationPrimitiveSchema[]=[];
        for(let current:GraphScope|undefined=scope,depth=0;current;current=context.scopeAs(current.resource,current.pointer+'/items','items'),depth++){
            if(depth>=128)throw new SourceError('limit.migration.items','Swagger Items conversion exceeds 128 nested schemas');
            result.push(migrationPrimitiveSchema(context,current,targetFamily,'swagger-flat'));
        }
        return Object.freeze(result);
    };
    const serialization=(scope:SourceLocation,value:any):Serialization|undefined=>{
        if(value.type!=='array')return;
        const format=value.collectionFormat??'csv';
        if(value.items?.type==='array'){
            issue(at(scope,'items'),'migration.parameter.nested-collection','RFC6570 parameter styles do not define nested Swagger collection serialization','target-representation');return;
        }
        if(format==='tsv'||['path','header'].includes(value.in)&&format!=='csv'){
            issue(at(scope,'collectionFormat'),'migration.parameter.collection','This Swagger collection encoding has no equivalent OpenAPI 3.0 parameter style','target-representation');return;
        }
        return Object.freeze({style:format==='ssv'?'spaceDelimited':format==='pipes'?'pipeDelimited':['query','formData'].includes(value.in)?'form':'simple',explode:format==='multi'});
    };
    // Carry the accepted document-URI meaning to modern targets; 3.0 keeps
    // the reviewed value in its separate Server-relative URL interpretation.
    const terms:MigrationTermsOutput[]=[];
    for(const {graph:context,scope}of scopes)if(scope.kind==='info'){
        const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value?.termsOfService;
        if(typeof value!=='string')continue;
        const location=at(scope,'termsOfService'),validity=documentUriValidity(value);
        if(validity!=='valid')issue(location,'migration.info.terms-uri',validity==='unsupported'
            ?'The Terms of Service text uses URI syntax that cannot be evaluated; migration cannot establish a target URL'
            :'Swagger Terms of Service text is not a URI reference; provide an intentional target URL before migration',validity==='unsupported'?'implementation':'target-representation');
        else if(issue(location,'migration.info.terms-uri-activation','Swagger Terms of Service is text; confirm that this exact value is intended to become a URL','decision',['interpret-terms-as-uri'])&&modernFamily(targetFamily))
            terms.push(Object.freeze({context,scope,source:location,uri:resolveUri(value,documentUriBase(context,scope)).href}));
    }
    const models:MigrationSwaggerUpgradePlan['models'][number][]=[],roots:MigrationSwaggerUpgradePlan['roots'][number][]=[];
    for(const [resource,specification]of graph.specifications)if(specification.family==='2.0'){
        const context=contexts.find(context=>context.root===resource)??graph,doc=context.docs.get(resource)!;
        const root=context.scopeAs(resource,'','root')!;
        const names=new Set(doc.dataNode('/definitions')?.children.keys());
        for(const original of doc.dataNode('/definitions')?.children.keys()??[]){
            const pointer='/definitions/'+escape(original),scope=context.scopeAs(resource,pointer,'schema');
            if(!scope)continue;
            let name=original;
            if(!permitsMemberName(componentNamePolicy('3.0'),name)){
                const stem='_migrated_model_'+createHash('sha256').update(JSON.stringify([resource,pointer])).digest('hex').slice(0,24);
                name=stem;let index=0;while(names.has(name))name=stem+'_'+(++index);names.add(name);
            }
            models.push(Object.freeze({context,scope,name}));
        }
        roots.push(Object.freeze({context,root,servers:Object.freeze(swaggerServers(context,resource,'',()=>({resource,pointer:'',generation:0,range:[0,0]}),resource).map(({url})=>Object.freeze({url})))}));
    }
    const flat:MigrationSwaggerFlat[]=[],security:MigrationSwaggerUpgradePlan['security'][number][]=[],parameterArrays:MigrationSwaggerUpgradePlan['parameterArrays'][number][]=[],parameterMaps:MigrationSwaggerUpgradePlan['parameterMaps'][number][]=[];
    const parameters=new Map(contexts.map(context=>[context,new ParameterSemantics(context)]));
    for(const {graph:context,scope}of scopes){
        const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
        if(scope.kind==='parameter-array')parameterArrays.push(Object.freeze({context,scope,members:Object.freeze(
            [...context.docs.get(scope.resource)!.dataNode(scope.pointer)!.children.keys()].map(index=>capturedParameter(parameters.get(context)!.occurrence({...scope,pointer:scope.pointer+'/'+index,kind:'parameter'}))))}));
        if(scope.kind==='parameter-map')parameterMaps.push(Object.freeze({context,scope,members:Object.freeze(
            [...context.docs.get(scope.resource)!.dataNode(scope.pointer)!.children.keys()].map(name=>Object.freeze({name,
                parameter:capturedParameter(parameters.get(context)!.occurrence({...scope,pointer:scope.pointer+'/'+escape(name),kind:'parameter'}))})))}));
        if(scope.kind==='parameter'&&typeof value?.$ref!=='string'&&!['body','formData'].includes(value.in))
            flat.push(Object.freeze({context,scope,fields:fields(context,scope,schemaFields),primitive:primitives(context,scope),serialization:serialization(scope,value)}));
        if(scope.kind==='header'){
            if(value.items?.type==='array')issue(at(scope,'items'),'migration.header.nested-collection','OpenAPI 3.0 Header Objects cannot retain a nested Swagger delimiter hierarchy','target-representation');
            if(value.collectionFormat&&value.collectionFormat!=='csv')issue(at(scope,'collectionFormat'),'migration.header.collection','OpenAPI 3.0 Header Objects cannot express this Swagger collection separator','target-representation');
            flat.push(Object.freeze({context,scope,fields:fields(context,scope,schemaFields),primitive:primitives(context,scope)}));
        }
        if(scope.kind==='security'&&['basic','oauth2'].includes(value.type)){
            const flow=value.type==='oauth2'?({implicit:'implicit',password:'password',application:'clientCredentials',accessCode:'authorizationCode'} as Record<string,string>)[value.flow]:undefined;
            security.push(Object.freeze({context,scope,type:value.type,flow,fieldSources:fields(context,scope,['authorizationUrl','tokenUrl','scopes'])}));
        }
    }
    const operations:MigrationSwaggerOperation[]=[];
    for(const context of [...contexts].sort((a,b)=>a.root.localeCompare(b.root)))for(const use of migrationOperationUses(context)){
        if(use.source.family!=='2.0')continue;
        const consumes=Object.freeze([...swaggerMedia(context,use.source.resource,use.source.pointer,'consumes')]);
        const produces=Object.freeze([...swaggerMedia(context,use.source.resource,use.source.pointer,'produces')]);
        const effective=parameters.get(context)!.operation(use.source.resource,use.source.pointer,use.pathItem);
        const body=effective.visible.find(parameter=>parameter.location==='body'),forms=Object.freeze(effective.visible.filter(parameter=>parameter.location==='formData').map(capturedParameter));
        const formSchemas=body?.definition?[]:forms.map(parameter=>{
            const definition=parameter.definition!,value=context.docs.get(definition.resource)!.dataNode(definition.pointer)!.value;
            const scope=context.scopeAs(definition.resource,definition.pointer,'parameter')!;
            return {parameter,definition,value,fields:fields(context,definition,[...schemaFields,'description',...Object.keys(value).filter(name=>name.startsWith('x-'))]),
                primitive:value.type==='file'?Object.freeze([]):primitives(context,scope)};
        });
        const formContent:MigrationSwaggerFormContent[]=[];
        if(!body?.definition&&forms.length)for(const mediaType of consumes){
            const essence=mediaType.split(';')[0].trim().toLowerCase();
            if(!['application/x-www-form-urlencoded','multipart/form-data'].includes(essence))issue(use.source,'migration.form.media','Native formData requires a concrete form media representation for migration','source-incomplete');
            const members:MigrationSwaggerFormMember[]=[];
            for(const captured of formSchemas){
                const {parameter,definition,value}=captured;
                const overrides:MigrationFieldPlan[]=[],retained:SourceLocation[]=[];
                let encoding:MigrationSwaggerFormMember['encoding'];
                if(value.type==='file'){
                    if(essence!=='multipart/form-data')issue(definition,'migration.form.file-media','Swagger file formData requires multipart/form-data','source-incomplete');
                    retained.push(...fields(context,definition,schemaFields.filter(field=>field!=='type')));
                    if(modernFamily(targetFamily)){
                        overrides.push({kind:'omit',source:at(definition,'type')});
                        encoding=Object.freeze({contentType:'application/octet-stream'});
                    }
                    else overrides.push({kind:'value',source:at(definition,'type'),value:'string'},{kind:'value',source:at(definition,'format'),value:'binary'});
                }
                if(value.allowEmptyValue!==true&&value.type==='string'&&(!Object.hasOwn(value,'minLength')||value.minLength===0))
                    overrides.push({kind:'value',source:at(definition,'minLength'),value:1});
                if(value.type==='array'){
                    if(value.items?.type==='array')issue(at(definition,'items'),'migration.form.nested-collection','This nested Swagger form collection cannot retain its delimiter hierarchy in OpenAPI 3.0','target-representation');
                    const format=value.collectionFormat??'csv';
                    if(essence==='multipart/form-data'&&targetFamily==='3.0'){
                        if(format!=='multi')issue(at(definition,'collectionFormat'),'migration.form.collection','OpenAPI 3.0 multipart arrays use repeated parts and cannot preserve this Swagger collection separator','target-representation');
                    }else if(format==='tsv')issue(at(definition,'collectionFormat'),'migration.form.collection','OpenAPI has no tabDelimited form encoding','target-representation');
                    else encoding=serialization(definition,value);
                    if(format!=='multi'&&value.items?.type==='string'){
                        const separator=format==='ssv'?' ':format==='pipes'?'|':',';
                        if(!Array.isArray(value.items.enum)||value.items.enum.some((item:unknown)=>typeof item!=='string'||item.includes(separator)))
                            issue(at(definition,'items'),'migration.form.collection-boundary','Separated string items need an exhaustive separator-free language certificate before RFC6570 expansion can preserve Swagger split boundaries','unavailable-proof');
                    }
                    if(value.allowEmptyValue!==true&&value.items?.type==='string'){
                        if(format==='multi'){
                            if(!Object.hasOwn(value.items,'minLength')||value.items.minLength===0)overrides.push({kind:'value',source:at(at(definition,'items'),'minLength'),value:1});
                        }else overrides.push({kind:'value',source:at(definition,'not'),value:{minItems:1,maxItems:1,items:{type:'string',enum:['']}}});
                    }
                }
                members.push(Object.freeze({parameter,fields:captured.fields,primitive:captured.primitive,
                    overrides:Object.freeze(overrides),retained:Object.freeze(retained),required:value.required===true,encoding}));
            }
            formContent.push(Object.freeze({mediaType,members:Object.freeze(members)}));
        }
        const declared=context.docs.get(use.source.resource)!.dataNode(use.source.pointer)!;
        const servers=declared.children.has('schemes')?Object.freeze(swaggerServers(context,use.source.resource,use.source.pointer,()=>({resource:context.root,pointer:'',generation:0,range:[0,0]})).map(({url})=>Object.freeze({url}))):undefined;
        operations.push(Object.freeze({context,use,body:body?capturedParameter(body):undefined,forms,consumes,produces,servers,formContent:Object.freeze(formContent)}));
    }
    return Object.freeze({contexts:Object.freeze([...contexts]),models:Object.freeze(models),flat:Object.freeze(flat),operations:Object.freeze(operations),roots:Object.freeze(roots),terms:Object.freeze(terms),
        security:Object.freeze(security),parameterArrays:Object.freeze(parameterArrays),parameterMaps:Object.freeze(parameterMaps),media:planSwaggerMedia(contexts,operations,issue)});
}
