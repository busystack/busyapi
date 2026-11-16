import {SourceDocument,SourceError,escape,segments,RawJsonValue} from './document';
import {separateYamlOwnership} from './source_yaml_ownership';

export type SourceLocation={resource:string;pointer:string};
export function outerCommentRanges(doc:SourceDocument,pointer:string,entryComments:boolean):[number,number][] {
    if(doc.format!=='yaml')return [];
    const node=doc.node(pointer),ranges=doc.comments(pointer,true).filter(range=>range[1]<=node.range[0]||range[0]>=node.range[1]);
    if(entryComments){
        const parent=pointer.slice(0,pointer.lastIndexOf('/')),siblings=[...doc.node(parent).children.values()];
        const index=siblings.findIndex(sibling=>sibling.pointer===pointer),previous=index>0?siblings[index-1].end:doc.node(parent).entryStart??0,start=node.entryStart??node.range[0];
        ranges.push(...doc.comments(parent,true).filter(range=>range[0]>=previous&&range[1]<=start));
    }
    const seen=new Set<string>();
    return ranges.sort((a,b)=>a[0]-b[0]).filter(range=>{const key=range.join(':');if(seen.has(key))return false;seen.add(key);return true;});
}
export function sourceValueIdentity(doc:SourceDocument,pointer:string):string {
    const node=doc.dataNode(pointer)!;
    if(node.kind==='object')return '{'+[...node.children].map(([name,child])=>JSON.stringify(name)+':'+sourceValueIdentity(doc,child.pointer)).join(',')+'}';
    if(node.kind==='array')return '['+[...node.children.values()].map(child=>sourceValueIdentity(doc,child.pointer)).join(',')+']';
    return typeof node.value==='number'?doc.dataJson(pointer).trim():JSON.stringify(node.value);
}

/** Own a refactoring CST while preserving its original captured document.
 * Alias separation and accepted field edits replace only the current syntax. */
export class SourcePlan {
    doc:SourceDocument;
    readonly presentationChanges:string[]=[];
    constructor(readonly original:SourceDocument) {
        if(original.issues.length){
            const error=original.issues[0];throw new SourceError(error.code,error.message,error.range,error.kind,error.source);
        }
        this.doc=original;
    }
    own(pointer:string,descendants=true,includeKey=false):void {
        this.located(pointer,()=>{
            const result=separateYamlOwnership(this.doc,pointer,descendants,includeKey);
            this.doc=result.document;this.presentationChanges.push(...result.changed);
        });
    }
    private blockParent(pointer:string):boolean {
        let at=pointer;
        while(at){at=at.slice(0,at.lastIndexOf('/'));if(this.doc.nodes.get(at)?.flow)return false;}
        return true;
    }
    private update(text:string){this.doc=new SourceDocument(text,this.original.id);if(this.doc.issues.length)throw new SourceError('migration.syntax','The planned CST change is ambiguous');}
    /** A refactoring field retains its original logical pointer after alias
     * ownership. Newly inserted fields report the nearest captured ancestor. */
    private located<T>(pointer:string,action:()=>T):T {
        try{return action();}catch(error){
            if(error instanceof SourceError&&!error.source){
                let at=[...this.doc.nodes.values()].find(node=>
                    [node.range,node.keyRange].some(range=>range?.[0]===error.range[0]&&range?.[1]===error.range[1]))?.pointer??pointer;
                while(at&&!this.original.dataNode(at))at=at.slice(0,at.lastIndexOf('/'));
                error.source={resource:this.original.id,pointer:at,range:error.range};
            }
            throw error;
        }
    }
    ensure(pointer:string):void {
        const existing=this.doc.nodes.get(pointer);
        if(existing&&!existing.alias)return;
        this.own(pointer,false);
        if(this.doc.nodes.has(pointer))return;
        const parts=segments(pointer);parts.pop();const parent=parts.length?'/'+parts.map(escape).join('/'):'';
        this.ensure(parent);
        this.own(parent,false);
        const owner=this.doc.node(parent);
        if(this.doc.format==='yaml'&&owner.flow&&!owner.children.size&&this.blockParent(parent)){
            this.located(parent,()=>this.doc.assertUnshared(parent));
            const inline=this.doc.text.slice(this.doc.lineStart(owner.range[0]),owner.range[0]).trim()!=='';
            this.update(this.doc.replace(...owner.range,(inline?this.doc.newline+' '.repeat(this.doc.indent(owner.range[0])+2):'')+JSON.stringify(segments(pointer).at(-1)!)+': {}'));
        }
        else this.update(this.doc.set(pointer,{}));
    }
    set(pointer:string,value:unknown):void {
        const current=this.doc.dataNode(pointer);
        // An identical primitive needs no physical edit, even when authored
        // through an alias. Numbers require exact lexemes and are excluded.
        if(current&&(value===null||typeof value==='string'||typeof value==='boolean')&&current.value===value)return;
        if(value instanceof RawJsonValue&&typeof current?.value==='number'&&this.doc.dataJson(pointer).trim()===value.text.trim())return;
        this.own(pointer);
        const parts=segments(pointer);parts.pop();this.ensure(parts.length?'/'+parts.map(escape).join('/'):'');
        this.located(pointer,()=>this.update(this.doc.set(pointer,value)));
    }
}
