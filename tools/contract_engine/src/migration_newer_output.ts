import {SourceError,escape} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {SourceLocation} from './source_plan';
import type {MigrationNewerObjectsPlan} from './migration_newer_objects';
import type {MigrationMediaOccurrence} from './migration_media_objects';
import {NamedMultipartEquivalence,namedMultipartFields} from './migration_named_multipart';
import {migrationAddressOccurrence,migrationReferenceOccurrence,migrationValueOccurrence,
    type MigrationOutputOccurrence} from './migration_occurrences';

export type MigrationNewerOutputEffect=Readonly<{
    context:ReferenceGraph;scope:GraphScope;occurrence?:MigrationMediaOccurrence;
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
}>;
export type MigrationNewerOutput=Readonly<{
    effects:readonly MigrationNewerOutputEffect[];
    history:readonly Readonly<{context:ReferenceGraph;source:SourceLocation}>[];
    preserved:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;layout:'array-item'|'response-header'}>[];
    pathItems:readonly Readonly<{context:ReferenceGraph;scope:GraphScope;callback:MigrationOutputOccurrence}>[];
}>;

/** Native lowering contributes final members to the existing occurrence.
 * Original contexts qualify media uses; inactive data stays opaque history.
 * Preserved typed candidates are delivered only by the compiler's actual
 * reference/resource-identity closure, not a second ownership registry. */
export function compileMigrationNewerOutput(plan:MigrationNewerObjectsPlan,callbacks:Readonly<{
    schema:(context:ReferenceGraph,scope:GraphScope,occurrence?:MigrationMediaOccurrence)=>MigrationOutputOccurrence;
    native:(context:ReferenceGraph,scope:GraphScope,occurrence?:MigrationMediaOccurrence)=>MigrationOutputOccurrence;
}>):MigrationNewerOutput {
    const effects:MigrationNewerOutputEffect[]=[],history:MigrationNewerOutput['history'][number][]=[],preserved:MigrationNewerOutput['preserved'][number][]=[],pathItems:MigrationNewerOutput['pathItems'][number][]=[];
    const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>Object.freeze({kind:'mapping',fields:new Map(fields)});
    const array=(members:readonly MigrationOutputOccurrence[]):MigrationOutputOccurrence=>Object.freeze({kind:'array',members:Object.freeze(members)});
    const effect=(context:ReferenceGraph,scope:GraphScope,occurrence?:MigrationMediaOccurrence)=>{
        const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set<string>();
        effects.push(Object.freeze({context,scope,...(occurrence?{occurrence}:{}),fields,omitted}));return {fields,omitted};
    };
    const origin=(context:ReferenceGraph,scope:GraphScope,pointer=scope.pointer)=>({document:context.docs.get(scope.resource)!,pointer,context,scope});
    const retain=(context:ReferenceGraph,source:SourceLocation)=>history.push(Object.freeze({context,source}));
    const preserve=(context:ReferenceGraph,scope:GraphScope,layout:'array-item'|'response-header')=>preserved.push(Object.freeze({context,scope,layout}));
    for(const fact of plan.native){
        const {fields,omitted}=effect(fact.context,fact.scope);
        for(const field of fact.retired)omitted.add(field.pointer.slice(fact.scope.pointer.length+1));
        for(const field of fact.values)fields.set(field.source.pointer.slice(fact.scope.pointer.length+1),
            Object.freeze({...migrationValueOccurrence(field.value),origin:origin(fact.context,fact.scope,field.source.pointer)}));
        for(const candidate of fact.preserve)preserve(fact.context,candidate.scope,candidate.layout);
    }
    for(const fact of plan.xml){
        if(fact.retireOnly)continue;
        const {fields}=effect(fact.context,fact.scope);fields.set('attribute',migrationValueOccurrence(fact.attribute));
        if(fact.wrapped!==undefined)fields.set('wrapped',migrationValueOccurrence(fact.wrapped));
        if(fact.arrayType)effect(fact.context,fact.schema).fields.set('type',migrationValueOccurrence('array'));
    }
    for(const fact of plan.discriminators){
        const {context,scope}=fact,document=context.docs.get(scope.resource)!;
        if(!fact.target)throw new SourceError('migration.output.discriminator','A proved fallback has no captured target Schema');
        const {fields,omitted}=effect(context,scope);omitted.add('defaultMapping');
        const at=scope.pointer+'/mapping',captured=context.scopeAs(scope.resource,at,'discriminator-map');
        const original=captured?callbacks.native(context,captured):undefined;
        const members=new Map<string,MigrationOutputOccurrence>(original?.kind==='captured'||original?.kind==='mapping'?original.fields:[]);
        const target=callbacks.schema(context,fact.target);
        const address=()=>migrationAddressOccurrence(target,origin(context,scope,fact.fallback.pointer));
        for(const name of fact.explicitNames)members.set(name,address());
        const unavailable=new Set([...fact.names,...document.dataNode(at)?.children.keys()??[]]);
        let inactive='_migrated_inactive_default',index=0;
        while(unavailable.has(inactive))inactive='_migrated_inactive_default_'+(++index);
        members.set(inactive,address());
        fields.set('mapping',original?.kind==='captured'?Object.freeze({...original,fields:members}):
            original?.kind==='mapping'?Object.freeze({...original,fields:members}):mapping(members));
    }
    for(const fact of plan.media){
        const {context,scope,occurrence}=fact,{fields,omitted}=effect(context,scope,occurrence);
        const schema=(scope:GraphScope)=>callbacks.schema(context,scope,occurrence);
        const retire=(name:string)=>{omitted.add(name);retain(context,{resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});};
        const named=fact.named?.certificate;
        if(named){
            fields.set('schema',new NamedMultipartEquivalence(context).schemaOutput(named,
                scope=>migrationReferenceOccurrence(schema(scope)),fact.named!.qualifiedTarget));
            const document=context.docs.get(scope.resource)!;
            for(const name of ['prefixEncoding','itemEncoding'])if(document.dataNode(scope.pointer+'/'+name))retain(context,{resource:scope.resource,pointer:scope.pointer+'/'+name});
            for(const candidate of [named.schema,named.item])if(candidate)preserve(context,candidate,'array-item');
            const encoding=new Map<string,MigrationOutputOccurrence>();
            for(const field of namedMultipartFields(named))if(field.rule){
                const rule=context.scopeAs(field.rule.resource,field.rule.pointer,'encoding');
                if(!rule)throw new SourceError('migration.output.encoding','A proved named field has no captured Encoding');
                encoding.set(field.name,callbacks.native(context,rule,occurrence));
            }
            if(encoding.size)fields.set('encoding',mapping(encoding));else omitted.add('encoding');
            for(const name of ['itemSchema','prefixEncoding','itemEncoding'])omitted.add(name);
        }else if(fact.item){
            omitted.add('itemSchema');preserve(context,fact.item.item,'array-item');
            if(fact.item.mode==='sequence'){
                const arraySchema=mapping([['type',migrationValueOccurrence('array')],['items',schema(fact.item.item)]]);
                fields.set('schema',fact.item.schema?mapping([['allOf',array([schema(fact.item.schema),arraySchema])]]):arraySchema);
            }
        }
        for(const encoding of fact.encoding){
            retire(encoding.source.pointer.slice(scope.pointer.length+1));
            for(const candidate of encoding.preserve)preserve(context,candidate.scope,candidate.layout);
        }
    }
    for(const fact of plan.pathItems)pathItems.push(Object.freeze({...fact,
        callback:mapping([['{$url}',callbacks.native(fact.context,fact.scope)]])}));
    return Object.freeze({effects:Object.freeze(effects),history:Object.freeze(history),preserved:Object.freeze(preserved),pathItems:Object.freeze(pathItems)});
}
