import {children} from './contexts';
import {escape,SourceError} from './document';
import {schemaResourceContextIdentity,type GraphScope,type GraphReference,type ReferenceGraph} from './reference_graph';
import {DiscriminatorModels} from './discriminator_models';

export type SwaggerDispatchState=Readonly<{
    context:ReferenceGraph;scope:GraphScope;active:readonly GraphScope[];
    literalBacked:boolean;
    reference?:Readonly<{source:GraphReference;target:SwaggerDispatchState}>;
    children:readonly Readonly<{scope:GraphScope;sameInstance:boolean;target:SwaggerDispatchState}>[];
    dispatcher?:Readonly<{
        propertyName:string;suppressed:boolean;
        choices:readonly Readonly<{name:string;model:GraphScope;target:SwaggerDispatchState}>[];
    }>;
}>;
export type SwaggerDispatch=Readonly<{
    roots:readonly SwaggerDispatchState[];states:readonly SwaggerDispatchState[];
}>;
type State={
    context:ReferenceGraph;scope:GraphScope;active:readonly GraphScope[];literalBacked:boolean;
    reference?:SwaggerDispatchState['reference'];
    children:SwaggerDispatchState['children'];dispatcher?:SwaggerDispatchState['dispatcher'];
};
const scopeKey=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer,scope.kind,
    schemaResourceContextIdentity(scope),scope.baseOrigin,scope.schemaParent,scope.sourceKind]);

/** Swagger dispatch belongs to an instance and an entry's model namespace.
 * Same-instance allOf/$ref applications inherit active dispatchers; property
 * and item instances restart them. This is an interpretation of the original
 * capture, with no generated owners, converted coordinates or source writes.
 * Literal-backed and independently named entry uses remain distinct states;
 * the final occurrence planner chooses their independent output placement. */
export function planSwaggerDispatch(contexts:readonly ReferenceGraph[]):SwaggerDispatch {
    const states=new Map<string,State>(),variants=new Set<string>(),roots:SwaggerDispatchState[]=[];
    const selections=new Map<ReferenceGraph,DiscriminatorModels>();
    let inspections=0;
    const sourceOf=(context:ReferenceGraph,scope:GraphScope)=>({...scope,range:context.docs.get(scope.resource)!.dataNode(scope.pointer)!.range});
    const fail=(context:ReferenceGraph,scope:GraphScope,code:string,message:string):never=>{
        const source=sourceOf(context,scope);throw new SourceError(code,message,source.range,'unsupported',source);
    };
    const inspect=(context:ReferenceGraph,scope:GraphScope)=>{
        if(++inspections>2000000)fail(context,scope,'limit.migration.discriminator','Specialized reference inspection exceeds its bounded work');
    };
    const select=(context:ReferenceGraph,scope:GraphScope,active:readonly GraphScope[],depth:number,variant=false):SwaggerDispatchState=>{
        inspect(context,scope);
        if(depth>=128)fail(context,scope,'limit.migration.discriminator','Same-instance discriminator composition exceeds 128 levels');
        const qualifier=[...active].sort((a,b)=>scopeKey(a).localeCompare(scopeKey(b)));
        const identity=JSON.stringify([context.root,scopeKey(scope),qualifier.map(scopeKey)]);
        if(variant&&!variants.has(identity)){
            if(variants.size>=1024)fail(context,scope,'limit.migration.discriminator','Discriminator specialization exceeds 1024 captured schema states');
            variants.add(identity);
        }
        const known=states.get(identity);if(known)return known;
        const state:State={context,scope,active:Object.freeze(qualifier),
            literalBacked:context.literalContainer(scope.resource,scope.pointer)!==undefined,children:Object.freeze([])};
        states.set(identity,state);
        const doc=context.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
        if(value===null||typeof value!=='object'||Array.isArray(value))return state;
        if(typeof value.$ref==='string'){
            const source=context.referenceAs(scope.resource,scope.pointer,'$ref','schema');
            if(source?.resolution!=='resolved')fail(context,scope,'migration.discriminator.reference','Selection requires a resolved same-instance schema reference');
            const target=context.scopeAs(source.targetResource!,source.targetPointer!,'schema');
            if(!target)fail(context,scope,'migration.discriminator.reference','The selected reference has no captured Schema Object');
            state.reference=Object.freeze({source,target:select(context,target,qualifier,0,qualifier.length>0)});
            return state;
        }
        const nested:SwaggerDispatchState['children'][number][]=[];
        const visit=(value:unknown,kind:string,pointer:string,field='')=>{
            for(const [name,item,next]of children(value,kind,scope.family)){
                inspect(context,scope);
                const at=pointer+'/'+escape(name),keyword=field||name;
                if(next==='schema'){
                    const child=context.scopeAs(scope.resource,at,'schema');
                    if(!child)fail(context,scope,'migration.discriminator.scope','The selected application has no captured child schema');
                    const sameInstance=keyword==='allOf';
                    nested.push(Object.freeze({scope:child,sameInstance,target:select(context,child,sameInstance?qualifier:[],sameInstance?depth+1:0)}));
                }else if(next==='schema-map'||next==='schema-array')visit(item,next,at,keyword);
            }
        };
        visit(value,'schema',scope.pointer);state.children=Object.freeze(nested);
        if(scope.family!=='2.0'||typeof value.discriminator!=='string')return state;
        if(qualifier.some(active=>scopeKey(active)===scopeKey(scope))){
            state.dispatcher=Object.freeze({propertyName:value.discriminator,suppressed:true,choices:Object.freeze([])});return state;
        }
        let selection=selections.get(context);
        if(!selection){selection=new DiscriminatorModels(context);selections.set(context,selection);}
        const next=Object.freeze([...qualifier,scope]),choices:NonNullable<SwaggerDispatchState['dispatcher']>['choices'][number][]=[];
        for(const [name,model]of selection.models(scope)){
            inspect(context,model);
            choices.push(Object.freeze({name,model,target:select(context,model,next,0,true)}));
        }
        state.dispatcher=Object.freeze({propertyName:value.discriminator,suppressed:false,choices:Object.freeze(choices)});
        return state;
    };
    for(const context of contexts)for(const scope of context.entryScopes()){
        if(scope.kind!=='schema'||scope.family!=='2.0')continue;
        const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(typeof value?.discriminator==='string'&&typeof value?.$ref!=='string')roots.push(select(context,scope,[],0));
    }
    for(const state of states.values())Object.freeze(state);
    return Object.freeze({roots:Object.freeze(roots),states:Object.freeze([...states.values()])});
}
